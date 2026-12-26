'use strict';

const app = document.getElementById('app');
const titleEl = document.getElementById('title');
const syncEl = document.getElementById('syncStatus');
const backBtn = document.getElementById('backBtn');
const logoutBtn = document.getElementById('logoutBtn');
const installBtn = document.getElementById('installBtn');
const toastEl = document.getElementById('toast');

let csrf = null;
let state = JSON.parse(localStorage.getItem('zakupy-state') || '{"lists":[],"items":[],"products":[]}');
let view = { name: 'lists', tab: 'active', listId: null, showBought: false };
let queue = JSON.parse(localStorage.getItem('zakupy-queue') || '[]');
let deferredInstall = null;
let pollTimer = null;
let draggingCard = false;
let suppressCardClick = false;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/ł/g,'l').trim();
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.add('hidden'), 2600);
}
function setSync(text) { syncEl.textContent = text; }
function saveLocal() {
  localStorage.setItem('zakupy-state', JSON.stringify(state));
  localStorage.setItem('zakupy-queue', JSON.stringify(queue));
}

async function api(action, payload) {
  const res = await fetch('api.php?action=' + encodeURIComponent(action), {
    method: payload === undefined ? 'GET' : 'POST',
    headers: payload === undefined ? {} : {'Content-Type':'application/json','X-CSRF':csrf || ''},
    body: payload === undefined ? undefined : JSON.stringify(payload),
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({ok:false,error:'Błąd serwera (' + res.status + ').'}));
  if (!res.ok || !data.ok) throw Object.assign(new Error(data.error || 'Błąd połączenia.'), {data, status:res.status});
  return data;
}

async function refresh(silent) {
  if (draggingCard) return;
  try {
    await flushQueue();
    const data = await api('state');
    state = data; saveLocal();
    setSync(queue.length ? 'Czeka na wysłanie: ' + queue.length : 'Zsynchronizowano ✓');
    render();
  } catch (e) {
    if (e.status === 401) { showLogin(); return; }
    setSync(navigator.onLine ? 'Brak połączenia z serwerem' : 'Offline — pokazuję ostatnią wersję');
    if (!silent) render();
  }
}

async function mutate(action, payload, optimistic) {
  if (optimistic) { optimistic(); saveLocal(); render(); }
  try {
    const data = await api(action, payload);
    state = data; saveLocal(); setSync('Zsynchronizowano ✓'); render();
  } catch (e) {
    if (e.status === 401) { showLogin(); return; }
    if (e.status >= 400 && e.status < 500) { toast(e.message); refresh(true); return; }
    queue.push({action, payload});
    saveLocal();
    setSync('Offline — zmiana wyśle się po powrocie sieci');
    toast('Zapisano na telefonie. Wyślę po powrocie sieci.');
  }
}

async function flushQueue() {
  while (queue.length) {
    const job = queue[0];
    const data = await api(job.action, job.payload);
    state = data;
    queue.shift();
    saveLocal();
  }
}

function currentList() { return state.lists.find(l => l.id === view.listId); }

function render() {
  backBtn.classList.toggle('hidden', view.name === 'lists' && view.tab === 'active');
  logoutBtn.classList.remove('hidden');
  if (view.name === 'list') renderList(); else renderLists();
}

function renderLists() {
  const archived = view.tab === 'archive';
  titleEl.textContent = archived ? 'Archiwum' : 'Lista zakupów';
  const lists = state.lists.filter(l => !!l.archived === archived);
  const archivedCount = state.lists.filter(l => l.archived).length;
  app.innerHTML = `
    ${archived ? '' : `
    <form class="new-list" id="newListForm">
      <input type="text" id="newListName" placeholder="Nazwa listy (opcjonalnie), np. Biedronka" maxlength="80" autocomplete="off">
      <button class="primary" type="submit">Utwórz</button>
    </form>`}
    ${lists.length > 1 ? '<div class="sort-hint">Przytrzymaj kafelek dłużej, aby zmienić kolejność list</div>' : ''}
    ${lists.length ? lists.map(l => {
      const total = l.todo_count + l.done_count;
      const pct = total ? Math.round(l.done_count / total * 100) : 0;
      return `<div class="card list-card" data-open="${l.id}">
        <div class="list-name">${esc(l.name)}</div>
        <div class="meta">${total === 0 ? 'Pusta lista' : `Do kupienia: ${l.todo_count} · Kupione: ${l.done_count}`}</div>
        ${total ? `<div class="progress"><i style="width:${pct}%"></i></div>` : ''}
        <div class="actions">
          ${archived
            ? `<button class="secondary" data-restore="${l.id}">Przywróć</button>`
            : `<button class="secondary" data-archive="${l.id}">Archiwizuj</button>`}
          <button class="secondary danger" data-delete-list="${l.id}">Usuń</button>
        </div>
      </div>`;
    }).join('') : `<div class="empty"><span class="big">${archived?'🗄️':'🛒'}</span>${archived?'Archiwum jest puste.':'Nie ma jeszcze żadnej listy.<br>Utwórz pierwszą powyżej.'}</div>`}
    ${archived ? '' : `<button class="archive-entry" id="openArchive">🗄️ Archiwum${archivedCount ? ' (' + archivedCount + ')' : ''}</button>`}
    <div class="footer-actions">
      <button class="secondary" id="changePassBtn">Zmień hasło</button>
      <button class="secondary" id="lockDeviceBtn">Zablokuj urządzenie</button>
    </div>
  `;

  const openArchive = document.getElementById('openArchive');
  if (openArchive) openArchive.onclick = () => { view.tab = 'archive'; render(); };
  document.getElementById('changePassBtn').onclick = async () => {
    const current = prompt('Obecne hasło rodzinne:');
    if (current === null) return;
    const next = prompt('Nowe hasło rodzinne (min. 6 znaków):');
    if (next === null) return;
    const again = prompt('Powtórz nowe hasło:');
    if (again === null) return;
    if (next !== again) { toast('Nowe hasła się różnią.'); return; }
    try {
      const data = await api('change_password', {current, new: next});
      state = data; saveLocal(); render();
      toast('Hasło zmienione. Telefony zalogowane wcześniej działają dalej.');
    } catch (e) { toast(e.message); }
  };
  document.getElementById('lockDeviceBtn').onclick = async () => {
    if (!confirm('Zablokować to urządzenie? Przy następnym otwarciu trzeba będzie podać hasło.')) return;
    try { await api('logout', {}); } catch (_) {}
    csrf = null; showLogin();
  };
  const form = document.getElementById('newListForm');
  if (form) form.onsubmit = async e => {
    e.preventDefault();
    let name = document.getElementById('newListName').value.trim();
    if (!name) {
      const d = new Date();
      const pad = n => String(n).padStart(2, '0');
      name = 'Nowa lista - ' + pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
    }
    try {
      const data = await api('create_list', {name, client_uuid: uuid()});
      state = data; saveLocal(); setSync('Zsynchronizowano ✓');
      if (data.created_id) {
        view = {name:'list', tab:'active', listId:data.created_id, showBought:false};
        render();
        const input = document.getElementById('addInput');
        if (input) input.focus();
      } else render();
    } catch (err) {
      if (err.status === 401) { showLogin(); return; }
      queue.push({action:'create_list', payload:{name, client_uuid: uuid()}});
      saveLocal();
      setSync('Offline — lista utworzy się po powrocie sieci');
      toast('Brak sieci. Lista utworzy się po powrocie połączenia.');
    }
  };
  app.querySelectorAll('[data-open]').forEach(card => card.onclick = e => {
    if (suppressCardClick) { suppressCardClick = false; return; }
    if (e.target.closest('button')) return;
    view = {name:'list', tab:view.tab, listId:Number(card.dataset.open), showBought:false};
    render();
  });
  bindListButtons();
  bindCardDrag();
}

// Ręczna segregacja list: przytrzymaj kafelek (~0,45 s), przeciągnij w nowe
// miejsce i puść. Kolejność zapisuje się na serwerze i synchronizuje telefony.
function bindCardDrag() {
  const cards = [...app.querySelectorAll('.list-card[data-open]')];
  if (cards.length < 2) return;
  cards.forEach(card => {
    card.addEventListener('contextmenu', e => e.preventDefault());
    card.addEventListener('pointerdown', e => {
      if (e.target.closest('button') || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const startY = e.clientY;
      const startIndex = cards.indexOf(card);
      const slot = card.offsetHeight + 12; // wysokość kafelka + margines
      const centers = cards.map(c => { const r = c.getBoundingClientRect(); return r.top + r.height / 2 + scrollY; });
      const startCenter = centers[startIndex];
      let active = false;
      let currentIndex = startIndex;
      let lastY = startY;

      const timer = setTimeout(() => {
        active = true;
        draggingCard = true;
        suppressCardClick = true;
        card.classList.add('dragging');
        card.style.touchAction = 'none';
        if (navigator.vibrate) navigator.vibrate(35);
        try { card.setPointerCapture(e.pointerId); } catch (_) {}
        document.addEventListener('touchmove', blockScroll, {passive:false});
        move(lastY);
      }, 450);

      function move(clientY) {
        lastY = clientY;
        if (!active) {
          if (Math.abs(clientY - startY) > 10) cleanup(); // to przewijanie, nie przytrzymanie
          return;
        }
        const dy = clientY - startY;
        card.style.transform = `translateY(${dy}px) scale(1.02)`;
        const center = startCenter + dy;
        let target = 0;
        cards.forEach((c, i) => { if (i !== startIndex && centers[i] < center) target++; });
        target = Math.max(0, Math.min(cards.length - 1, target));
        if (target !== currentIndex) {
          currentIndex = target;
          cards.forEach((c, i) => {
            if (c === card) return;
            c.classList.add('shift');
            let shift = 0;
            if (startIndex < currentIndex && i > startIndex && i <= currentIndex) shift = -slot;
            if (startIndex > currentIndex && i < startIndex && i >= currentIndex) shift = slot;
            c.style.transform = shift ? `translateY(${shift}px)` : '';
          });
        }
        // Przewijanie strony, gdy kafelek zbliża się do krawędzi ekranu.
        if (clientY < 90) window.scrollBy(0, -12);
        else if (clientY > innerHeight - 90) window.scrollBy(0, 12);
      }
      function blockScroll(ev) { if (active) ev.preventDefault(); }
      function cleanup() {
        clearTimeout(timer);
        document.removeEventListener('touchmove', blockScroll);
        card.removeEventListener('pointermove', onMove);
        card.removeEventListener('pointerup', onUp);
        card.removeEventListener('pointercancel', onUp);
      }
      function onMove(ev) { move(ev.clientY); }
      function onUp() {
        const wasActive = active;
        cleanup();
        if (!wasActive) return;
        draggingCard = false;
        card.classList.remove('dragging');
        card.style.transform = '';
        card.style.touchAction = '';
        cards.forEach(c => { c.classList.remove('shift'); c.style.transform = ''; });
        setTimeout(() => { suppressCardClick = false; }, 350);
        if (currentIndex === startIndex) { render(); return; }
        const ids = cards.map(c => Number(c.dataset.open));
        const [moved] = ids.splice(startIndex, 1);
        ids.splice(currentIndex, 0, moved);
        mutate('reorder_lists', {ids}, () => {
          const byId = new Map(state.lists.map(l => [l.id, l]));
          let k = 0;
          state.lists = state.lists.map(l => ids.includes(l.id) ? byId.get(ids[k++]) : l);
          ids.forEach((id, i) => { const l = byId.get(id); if (l) l.sort_order = i; });
        });
        toast('Kolejność list zapisana');
      }
      card.addEventListener('pointermove', onMove);
      card.addEventListener('pointerup', onUp);
      card.addEventListener('pointercancel', onUp);
    });
  });
}

function bindListButtons() {
  app.querySelectorAll('[data-archive]').forEach(b => b.onclick = () =>
    mutate('archive_list', {id:Number(b.dataset.archive), archived:true}, () => {
      const l = state.lists.find(x => x.id == b.dataset.archive); if (l) l.archived = 1;
      if (view.name === 'list') view = {name:'lists', tab:'active', listId:null, showBought:false};
    }));
  app.querySelectorAll('[data-restore]').forEach(b => b.onclick = () =>
    mutate('archive_list', {id:Number(b.dataset.restore), archived:false}, () => {
      const l = state.lists.find(x => x.id == b.dataset.restore); if (l) l.archived = 0;
    }));
  app.querySelectorAll('[data-delete-list]').forEach(b => b.onclick = () => {
    const l = state.lists.find(x => x.id == b.dataset.deleteList);
    if (!confirm('Usunąć listę „' + (l ? l.name : '') + '” bezpowrotnie?')) return;
    mutate('delete_list', {id:Number(b.dataset.deleteList)}, () => {
      state.lists = state.lists.filter(x => x.id != b.dataset.deleteList);
      state.items = state.items.filter(x => x.list_id != b.dataset.deleteList);
      view = {name:'lists', tab:view.tab, listId:null, showBought:false};
    });
  });
}

function itemRow(item) {
  return `<div class="item ${item.done?'done':''}">
    <button class="check" data-toggle="${item.id}" aria-label="${item.done?'Cofnij do kupienia':'Oznacz jako kupione'}">${item.done?'✓':''}</button>
    <div class="item-name" data-toggle="${item.id}">${esc(item.name)}</div>
    <button class="del" data-delete-item="${item.id}" aria-label="Usuń pozycję">×</button>
  </div>`;
}

function renderList() {
  const list = currentList();
  if (!list) { view = {name:'lists', tab:'active', listId:null, showBought:false}; renderLists(); return; }
  titleEl.textContent = list.name;
  const items = state.items.filter(i => i.list_id === list.id);
  const todo = items.filter(i => !i.done);
  const bought = items.filter(i => i.done);

  app.innerHTML = `
    ${todo.length ? todo.map(itemRow).join('') :
      `<div class="empty"><span class="big">✅</span>${bought.length ? 'Wszystko kupione.' : 'Lista jest pusta.<br>Dodaj pierwszy produkt poniżej.'}</div>`}
    ${bought.length ? `
      <button class="bought-toggle" id="boughtToggle">${view.showBought ? '▾ Zwiń kupione' : '▸ Rozwiń kupione'} (${bought.length})</button>
      ${view.showBought ? bought.map(itemRow).join('') + `
        <div class="actions"><button class="secondary danger" id="clearBought">Usuń kupione z listy</button></div>` : ''}
    ` : ''}
    <div class="actions" style="margin-top:22px">
      <button class="secondary" id="renameList">Zmień nazwę</button>
      ${list.archived
        ? `<button class="secondary" data-restore="${list.id}">Przywróć z archiwum</button>`
        : `<button class="secondary" data-archive="${list.id}">Archiwizuj listę</button>`}
      <button class="secondary danger" data-delete-list="${list.id}">Usuń listę</button>
    </div>
    <div class="addbar"><div class="addbar-inner">
      <div class="suggestions hidden" id="suggestions"></div>
      <form class="add-row" id="addForm">
        <input type="text" id="addInput" placeholder="Dodaj produkt…" maxlength="120" autocomplete="off" enterkeyhint="done">
        <button class="primary" type="submit" aria-label="Dodaj">＋</button>
      </form>
    </div></div>
  `;

  const toggleBought = document.getElementById('boughtToggle');
  if (toggleBought) toggleBought.onclick = () => { view.showBought = !view.showBought; render(); };
  const clear = document.getElementById('clearBought');
  if (clear) clear.onclick = () => {
    if (!confirm('Usunąć wszystkie kupione pozycje z tej listy?')) return;
    mutate('clear_bought', {list_id:list.id}, () => {
      state.items = state.items.filter(i => !(i.list_id === list.id && i.done));
    });
  };
  document.getElementById('renameList').onclick = () => {
    const name = prompt('Nowa nazwa listy:', list.name);
    if (name && name.trim()) mutate('rename_list', {id:list.id, name:name.trim()});
  };
  bindListButtons();

  app.querySelectorAll('[data-toggle]').forEach(el => el.onclick = () => {
    const item = state.items.find(i => i.id == el.dataset.toggle);
    if (!item) return;
    const done = !item.done;
    mutate('toggle_item', {id:item.id, done}, () => { item.done = done ? 1 : 0; });
  });
  app.querySelectorAll('[data-delete-item]').forEach(b => b.onclick = () => {
    mutate('delete_item', {id:Number(b.dataset.deleteItem)}, () => {
      state.items = state.items.filter(i => i.id != b.dataset.deleteItem);
    });
  });

  const input = document.getElementById('addInput');
  const sugg = document.getElementById('suggestions');
  const already = new Set(todo.map(i => norm(i.name)));

  function showSuggestions() {
    const q = norm(input.value);
    if (!q) { sugg.classList.add('hidden'); return; }
    const hits = state.products
      .filter(p => norm(p.name).includes(q) && !already.has(norm(p.name)))
      .slice(0, 8);
    if (!hits.length) { sugg.classList.add('hidden'); return; }
    sugg.innerHTML = hits.map(p =>
      `<button type="button" data-sugg="${esc(p.name)}"><span>${esc(p.name)}</span><small>${p.use_count > 1 ? '×' + p.use_count : ''}</small></button>`).join('');
    sugg.classList.remove('hidden');
    sugg.querySelectorAll('[data-sugg]').forEach(b => b.onclick = () => addProduct(b.dataset.sugg));
  }
  function addProduct(name) {
    name = name.trim();
    if (!name) return;
    input.value = '';
    sugg.classList.add('hidden');
    mutate('add_item', {list_id:list.id, name, client_uuid:uuid()});
    setTimeout(() => { const i2 = document.getElementById('addInput'); if (i2) i2.focus(); }, 50);
  }
  input.oninput = showSuggestions;
  input.onfocus = showSuggestions;
  document.getElementById('addForm').onsubmit = e => { e.preventDefault(); addProduct(input.value); };
}

function showAuth(setup) {
  titleEl.textContent = 'Lista zakupów';
  backBtn.classList.add('hidden');
  logoutBtn.classList.add('hidden');
  setSync(setup ? 'Pierwsze uruchomienie' : 'Wymagane hasło rodzinne');
  app.innerHTML = `<div class="card auth">
    <h2>${setup ? 'Ustaw hasło rodzinne' : 'Hasło rodzinne'}</h2>
    <p>${setup
      ? 'To hasło poda każdy domownik przy pierwszym otwarciu aplikacji na swoim telefonie. Potem telefon je zapamięta.'
      : 'Podaj hasło ustawione przy pierwszym uruchomieniu. Telefon zapamięta je na długo.'}</p>
    <form id="authForm">
      <input type="password" id="authPass" placeholder="Hasło" autocomplete="${setup?'new-password':'current-password'}" required>
      ${setup ? '<input type="password" id="authPass2" placeholder="Powtórz hasło" autocomplete="new-password" required>' : ''}
      <div class="error hidden" id="authError"></div>
      <button class="primary" type="submit">${setup ? 'Ustaw i otwórz listy' : 'Otwórz listy'}</button>
    </form>
  </div>`;
  document.getElementById('authForm').onsubmit = async e => {
    e.preventDefault();
    const pass = document.getElementById('authPass').value;
    const err = document.getElementById('authError');
    if (setup && pass !== document.getElementById('authPass2').value) {
      err.textContent = 'Hasła się różnią.'; err.classList.remove('hidden'); return;
    }
    try {
      const data = await api(setup ? 'setup' : 'login', {password: pass});
      csrf = data.csrf;
      await refresh();
      startPolling();
    } catch (ex) {
      err.textContent = ex.message; err.classList.remove('hidden');
    }
  };
}
function showLogin() { showAuth(false); }

function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && !document.activeElement?.matches('input')) refresh(true);
  }, 5000);
}

backBtn.onclick = () => {
  if (view.name === 'lists' && view.tab === 'archive') view.tab = 'active';
  else view = {name:'lists', tab:view.tab, listId:null, showBought:false};
  render();
};
logoutBtn.onclick = async () => {
  if (!confirm('Wylogować ten telefon?')) return;
  try { await api('logout', {}); } catch (_) {}
  csrf = null; showLogin();
};
window.addEventListener('online', () => refresh(true));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && csrf && !document.activeElement?.matches('input')) refresh(true);
});

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  deferredInstall = e;
  installBtn.classList.remove('hidden');
});
installBtn.onclick = async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  installBtn.classList.add('hidden');
};

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(reg => {
    reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
  }).catch(() => {});
  let reloadedForUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadedForUpdate) return;
    reloadedForUpdate = true;
    location.reload();
  });
}

(async function init() {
  try {
    const status = await api('status');
    csrf = status.csrf;
    if (status.setup_needed) { showAuth(true); return; }
    if (!status.logged_in) { showLogin(); return; }
    render();
    await refresh(true);
    startPolling();
  } catch (_) {
    setSync('Offline — pokazuję ostatnią wersję');
    render();
  }
})();
