<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

$root = __DIR__;
$configFile = $root . '/config.php';
$dataDir = $root . '/data';
$dbFile = $dataDir . '/zakupy.sqlite';

function out(array $data, int $code = 200): void {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}
function body(): array {
    $raw = file_get_contents('php://input');
    $data = json_decode($raw ?: '{}', true);
    return is_array($data) ? $data : [];
}
function clean(string $s, int $max = 120): string {
    $s = trim(preg_replace('/\s+/u', ' ', $s));
    return mb_substr($s, 0, $max);
}
function norm(string $s): string {
    $s = mb_strtolower(clean($s), 'UTF-8');
    $map = ['ą'=>'a','ć'=>'c','ę'=>'e','ł'=>'l','ń'=>'n','ó'=>'o','ś'=>'s','ź'=>'z','ż'=>'z'];
    return strtr($s, $map);
}

$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');

session_name('zakupy_sess');
session_set_cookie_params([
    'lifetime' => 60 * 60 * 24 * 365, // hasło wpisane raz, urządzenie pamięta je rok
    'path' => '/',
    'secure' => $isHttps,
    'httponly' => true,
    'samesite' => 'Lax',
]);
session_start();

$config = file_exists($configFile) ? require $configFile : null;
$action = $_GET['action'] ?? '';

if ($action === 'status') {
    out([
        'ok' => true,
        'setup_needed' => !$config,
        'logged_in' => !empty($_SESSION['auth']),
        'csrf' => $_SESSION['csrf'] ?? null,
        'sqlite' => in_array('sqlite', PDO::getAvailableDrivers(), true),
        'https' => $isHttps,
    ]);
}

if ($action === 'setup') {
    if ($config) out(['ok'=>false,'error'=>'Aplikacja jest już skonfigurowana.'], 409);
    if (!in_array('sqlite', PDO::getAvailableDrivers(), true)) {
        out(['ok'=>false,'error'=>'Hosting nie ma rozszerzenia PDO SQLite. Włącz je w panelu PHP albo daj znać Stefanowi.'], 500);
    }
    $b = body();
    $pass = (string)($b['password'] ?? '');
    if (mb_strlen($pass) < 6) out(['ok'=>false,'error'=>'Hasło rodzinne musi mieć co najmniej 6 znaków.'], 422);
    if (!is_dir($dataDir)) mkdir($dataDir, 0775, true);
    $cfg = "<?php\nreturn [\n    'password_hash' => " . var_export(password_hash($pass, PASSWORD_DEFAULT), true) . ",\n    'created_at' => " . var_export(date('c'), true) . ",\n];\n";
    if (file_put_contents($configFile, $cfg, LOCK_EX) === false) {
        out(['ok'=>false,'error'=>'Nie mogę zapisać konfiguracji. Sprawdź uprawnienia zapisu folderu aplikacji.'], 500);
    }
    $_SESSION['auth'] = true;
    $_SESSION['csrf'] = bin2hex(random_bytes(24));
    out(['ok'=>true,'csrf'=>$_SESSION['csrf']]);
}

if (!$config) out(['ok'=>false,'error'=>'Najpierw ustaw hasło rodzinne.','setup_needed'=>true], 401);

if ($action === 'login') {
    // Prosta blokada zgadywania hasła: 5 błędów z jednego adresu = 5 minut przerwy.
    if (!is_dir($dataDir)) mkdir($dataDir, 0775, true);
    $attemptsFile = $dataDir . '/login_attempts.json';
    $attempts = file_exists($attemptsFile) ? (json_decode(file_get_contents($attemptsFile), true) ?: []) : [];
    $ipKey = hash('sha256', $_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $now = time();
    $attempts = array_filter($attempts, fn($t) => is_array($t) && (($t['until'] ?? 0) > $now || ($t['last'] ?? 0) > $now - 300));
    $rec = $attempts[$ipKey] ?? ['count' => 0, 'until' => 0, 'last' => 0];
    if (($rec['until'] ?? 0) > $now) {
        out(['ok'=>false,'error'=>'Za dużo błędnych prób. Spróbuj ponownie za kilka minut.'], 429);
    }
    $b = body();
    if (!password_verify((string)($b['password'] ?? ''), $config['password_hash'])) {
        $rec['count'] = ($rec['count'] ?? 0) + 1;
        $rec['last'] = $now;
        if ($rec['count'] >= 5) { $rec['until'] = $now + 300; $rec['count'] = 0; }
        $attempts[$ipKey] = $rec;
        file_put_contents($attemptsFile, json_encode($attempts), LOCK_EX);
        out(['ok'=>false,'error'=>'Błędne hasło.'], 401);
    }
    unset($attempts[$ipKey]);
    file_put_contents($attemptsFile, json_encode($attempts), LOCK_EX);
    session_regenerate_id(true);
    $_SESSION['auth'] = true;
    $_SESSION['csrf'] = bin2hex(random_bytes(24));
    out(['ok'=>true,'csrf'=>$_SESSION['csrf']]);
}

if (empty($_SESSION['auth'])) out(['ok'=>false,'error'=>'Zaloguj się hasłem rodzinnym.'], 401);

if ($action === 'logout') {
    $_SESSION = [];
    session_destroy();
    out(['ok'=>true]);
}

// CSRF for mutations
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $token = $_SERVER['HTTP_X_CSRF'] ?? '';
    if (empty($_SESSION['csrf']) || !hash_equals($_SESSION['csrf'], $token)) {
        out(['ok'=>false,'error'=>'Sesja wygasła. Odśwież aplikację.'], 403);
    }
}

if (!is_dir($dataDir)) mkdir($dataDir, 0775, true);
try {
    $pdo = new PDO('sqlite:' . $dbFile, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
} catch (Throwable $e) {
    out(['ok'=>false,'error'=>'Nie mogę otworzyć bazy SQLite. Sprawdź uprawnienia folderu data.'], 500);
}
$pdo->exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
$pdo->exec("CREATE TABLE IF NOT EXISTS lists(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_uuid TEXT UNIQUE,
    name TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
)");
$pdo->exec("CREATE TABLE IF NOT EXISTS items(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_uuid TEXT UNIQUE,
    list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
)");
// Ręczna kolejność list (przeciąganie kafelków): kolumna dokładana do istniejących baz.
$cols = array_column($pdo->query("PRAGMA table_info(lists)")->fetchAll(), 'name');
if (!in_array('sort_order', $cols, true)) {
    $pdo->exec("ALTER TABLE lists ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
    $rows = $pdo->query("SELECT id FROM lists ORDER BY archived ASC, updated_at DESC, id DESC")->fetchAll();
    $upd = $pdo->prepare("UPDATE lists SET sort_order=? WHERE id=?");
    foreach ($rows as $i => $row) $upd->execute([$i, $row['id']]);
}
$pdo->exec("CREATE TABLE IF NOT EXISTS products(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL UNIQUE,
    use_count INTEGER NOT NULL DEFAULT 1,
    last_used TEXT NOT NULL
)");

function state(PDO $pdo): array {
    $lists = $pdo->query("SELECT l.*,
        (SELECT COUNT(*) FROM items i WHERE i.list_id=l.id AND i.done=0) AS todo_count,
        (SELECT COUNT(*) FROM items i WHERE i.list_id=l.id AND i.done=1) AS done_count
        FROM lists l ORDER BY l.archived ASC, l.sort_order DESC, l.updated_at DESC")->fetchAll();
    $items = $pdo->query("SELECT * FROM items ORDER BY done ASC, id DESC")->fetchAll();
    $products = $pdo->query("SELECT name, use_count FROM products ORDER BY use_count DESC, last_used DESC LIMIT 500")->fetchAll();
    foreach ($lists as &$l) {
        $l['id'] = (int)$l['id']; $l['archived'] = (int)$l['archived']; $l['sort_order'] = (int)($l['sort_order'] ?? 0);
        $l['todo_count'] = (int)$l['todo_count']; $l['done_count'] = (int)$l['done_count'];
    }
    foreach ($items as &$i) {
        $i['id'] = (int)$i['id']; $i['list_id'] = (int)$i['list_id']; $i['done'] = (int)$i['done'];
    }
    return ['ok'=>true,'lists'=>$lists,'items'=>$items,'products'=>$products,'server_time'=>date('c')];
}
function touchList(PDO $pdo, int $id): void {
    $st = $pdo->prepare("UPDATE lists SET updated_at=? WHERE id=?");
    $st->execute([date('c'), $id]);
}

$b = body();
switch ($action) {
    case 'state':
        out(state($pdo));

    case 'create_list': {
        $name = clean((string)($b['name'] ?? ''), 80);
        if ($name === '') $name = 'Nowa lista - ' . date('d.m.Y');
        $uuid = clean((string)($b['client_uuid'] ?? ''), 64) ?: null;
        $maxOrder = (int)$pdo->query("SELECT COALESCE(MAX(sort_order),0) FROM lists WHERE archived=0")->fetchColumn();
        $st = $pdo->prepare("INSERT OR IGNORE INTO lists(client_uuid,name,sort_order,created_at,updated_at) VALUES(?,?,?,?,?)");
        $st->execute([$uuid, $name, $maxOrder + 1, date('c'), date('c')]);
        $createdId = (int)$pdo->lastInsertId();
        if (!$createdId && $uuid) {
            $q = $pdo->prepare("SELECT id FROM lists WHERE client_uuid=?");
            $q->execute([$uuid]);
            $createdId = (int)($q->fetch()['id'] ?? 0);
        }
        $result = state($pdo);
        $result['created_id'] = $createdId ?: null;
        out($result);
    }
    case 'rename_list': {
        $name = clean((string)($b['name'] ?? ''), 80);
        if ($name === '') out(['ok'=>false,'error'=>'Podaj nazwę listy.'], 422);
        $st = $pdo->prepare("UPDATE lists SET name=?, updated_at=? WHERE id=?");
        $st->execute([$name, date('c'), (int)$b['id']]);
        out(state($pdo));
    }
    case 'archive_list': {
        $st = $pdo->prepare("UPDATE lists SET archived=?, updated_at=? WHERE id=?");
        $st->execute([!empty($b['archived']) ? 1 : 0, date('c'), (int)$b['id']]);
        out(state($pdo));
    }
    case 'delete_list': {
        $st = $pdo->prepare("DELETE FROM lists WHERE id=?");
        $st->execute([(int)$b['id']]);
        out(state($pdo));
    }
    case 'add_item': {
        $listId = (int)($b['list_id'] ?? 0);
        $name = clean((string)($b['name'] ?? ''), 120);
        if (!$listId || $name === '') out(['ok'=>false,'error'=>'Podaj produkt.'], 422);
        $uuid = clean((string)($b['client_uuid'] ?? ''), 64) ?: null;
        $st = $pdo->prepare("INSERT OR IGNORE INTO items(client_uuid,list_id,name,created_at,updated_at) VALUES(?,?,?,?,?)");
        $st->execute([$uuid, $listId, $name, date('c'), date('c')]);
        if ($st->rowCount() > 0) {
            $st2 = $pdo->prepare("INSERT INTO products(name,name_norm,use_count,last_used) VALUES(?,?,1,?)
                ON CONFLICT(name_norm) DO UPDATE SET name=excluded.name, use_count=use_count+1, last_used=excluded.last_used");
            $st2->execute([$name, norm($name), date('c')]);
        }
        touchList($pdo, $listId);
        out(state($pdo));
    }
    case 'toggle_item': {
        $id = (int)($b['id'] ?? 0);
        $done = !empty($b['done']) ? 1 : 0;
        $st = $pdo->prepare("UPDATE items SET done=?, updated_at=? WHERE id=?");
        $st->execute([$done, date('c'), $id]);
        $q = $pdo->prepare("SELECT list_id FROM items WHERE id=?");
        $q->execute([$id]);
        if ($row = $q->fetch()) touchList($pdo, (int)$row['list_id']);
        out(state($pdo));
    }
    case 'delete_item': {
        $st = $pdo->prepare("DELETE FROM items WHERE id=?");
        $st->execute([(int)$b['id']]);
        out(state($pdo));
    }
    case 'clear_bought': {
        $st = $pdo->prepare("DELETE FROM items WHERE list_id=? AND done=1");
        $st->execute([(int)$b['list_id']]);
        touchList($pdo, (int)$b['list_id']);
        out(state($pdo));
    }
    case 'reorder_lists': {
        $ids = $b['ids'] ?? [];
        if (!is_array($ids) || !$ids) out(['ok'=>false,'error'=>'Brak kolejności list.'], 422);
        $pdo->beginTransaction();
        try {
            $st = $pdo->prepare("UPDATE lists SET sort_order=? WHERE id=?");
            $ids = array_values($ids);
            foreach ($ids as $i => $id) $st->execute([count($ids) - $i, (int)$id]);
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            out(['ok'=>false,'error'=>'Nie udało się zapisać kolejności.'], 500);
        }
        out(state($pdo));
    }
    case 'import_lists': {
        // Jednorazowy import np. z Listonic: {lists:[{name, archived, external_id,
        // items:[{name, done, quantity, unit, note}]}]}. Ponowny import tej samej
        // listy (ten sam external_id) jest pomijany, więc nie dubluje danych.
        $lists = $b['lists'] ?? [];
        if (!is_array($lists) || !$lists) out(['ok'=>false,'error'=>'Brak list do importu.'], 422);
        $imported = 0; $skipped = 0; $itemCount = 0;
        $pdo->beginTransaction();
        try {
            foreach ($lists as $list) {
                if (!is_array($list)) continue;
                $name = clean((string)($list['name'] ?? ''), 80);
                if ($name === '') $name = 'Nowa lista - ' . date('d.m.Y');
                $ext = clean((string)($list['external_id'] ?? ''), 64);
                $uuid = $ext !== '' ? 'import-' . $ext : null;
                if ($uuid) {
                    $q = $pdo->prepare("SELECT id FROM lists WHERE client_uuid=?");
                    $q->execute([$uuid]);
                    if ($q->fetch()) { $skipped++; continue; }
                }
                $st = $pdo->prepare("INSERT INTO lists(client_uuid,name,archived,created_at,updated_at) VALUES(?,?,?,?,?)");
                $st->execute([$uuid, $name, !empty($list['archived']) ? 1 : 0, date('c'), date('c')]);
                $listId = (int)$pdo->lastInsertId();
                $imported++;
                foreach (($list['items'] ?? []) as $item) {
                    if (!is_array($item)) continue;
                    $itemName = clean((string)($item['name'] ?? ''), 120);
                    if ($itemName === '') continue;
                    $qty = clean((string)($item['quantity'] ?? ''), 20);
                    $unit = clean((string)($item['unit'] ?? ''), 20);
                    $note = clean((string)($item['note'] ?? ''), 60);
                    $suffix = trim($qty . ' ' . $unit);
                    if ($suffix !== '' && $suffix !== '1') $itemName .= ' — ' . $suffix;
                    if ($note !== '') $itemName .= ' (' . $note . ')';
                    $itemName = mb_substr($itemName, 0, 160);
                    $st2 = $pdo->prepare("INSERT INTO items(list_id,name,done,created_at,updated_at) VALUES(?,?,?,?,?)");
                    $st2->execute([$listId, $itemName, !empty($item['done']) ? 1 : 0, date('c'), date('c')]);
                    $itemCount++;
                    $base = clean((string)($item['name'] ?? ''), 120);
                    $st3 = $pdo->prepare("INSERT INTO products(name,name_norm,use_count,last_used) VALUES(?,?,1,?)
                        ON CONFLICT(name_norm) DO UPDATE SET use_count=use_count+1, last_used=excluded.last_used");
                    $st3->execute([$base, norm($base), date('c')]);
                }
            }
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            out(['ok'=>false,'error'=>'Import nie powiódł się, baza bez zmian.'], 500);
        }
        $result = state($pdo);
        $result['imported_lists'] = $imported;
        $result['skipped_lists'] = $skipped;
        $result['imported_items'] = $itemCount;
        out($result);
    }
    case 'change_password': {
        $current = (string)($b['current'] ?? '');
        $newPass = (string)($b['new'] ?? '');
        if (!password_verify($current, $config['password_hash'])) {
            out(['ok'=>false,'error'=>'Obecne hasło jest błędne.'], 401);
        }
        if (mb_strlen($newPass) < 6) out(['ok'=>false,'error'=>'Nowe hasło musi mieć co najmniej 6 znaków.'], 422);
        $cfg = "<?php\nreturn [\n    'password_hash' => " . var_export(password_hash($newPass, PASSWORD_DEFAULT), true)
             . ",\n    'created_at' => " . var_export($config['created_at'] ?? date('c'), true) . ",\n];\n";
        if (file_put_contents($configFile, $cfg, LOCK_EX) === false) {
            out(['ok'=>false,'error'=>'Nie mogę zapisać nowego hasła. Sprawdź uprawnienia zapisu.'], 500);
        }
        out(state($pdo));
    }
    default:
        out(['ok'=>false,'error'=>'Nieznana akcja.'], 404);
}
