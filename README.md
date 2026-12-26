# Lista zakupów (PWA)

Prosta rodzinna lista zakupów bez reklam, inspirowana dawnym Listonic.
Na Androidzie instaluje się z Chrome jak normalna aplikacja (ikona na
ekranie, pełny ekran), a dane wszystkich telefonów synchronizują się
przez bazę SQLite na własnym hostingu. Aktualizacje robi się raz na
hostingu — telefony same pobiorą nową wersję, bez Google Play.

## Funkcje

- Nazwane listy; pusta nazwa tworzy „Nowa lista - [data]" i od razu
  otwiera listę z kursorem na dodawaniu produktu.
- Podpowiedzi zapamiętanych produktów przy dodawaniu (sortowane od
  najczęściej używanych, działają też bez polskich znaków).
- Odznaczony produkt trafia do zwiniętej sekcji „Rozwiń kupione";
  pomyłkę można cofnąć.
- Najnowsze listy i produkty na górze.
- Ręczna segregacja list: przytrzymaj kafelek dłużej i przeciągnij.
- Ukryte archiwum list z przywracaniem; listy można też usuwać.
- Jedno hasło rodzinne, zapamiętywane na urządzeniu (rok), blokada po
  5 błędnych próbach, zmiana hasła i blokada urządzenia w aplikacji.
- Offline: ostatnia wersja list + kolejkowanie zmian do wysłania.
- Import list przez API (`api.php?action=import_lists`, format:
  `{lists:[{name, external_id, archived, items:[{name, done, quantity,
  unit, note}]}]}`; ponowny import tego samego `external_id` jest pomijany).

## Wymagania

- PHP 8.0+ z rozszerzeniem PDO SQLite.
- HTTPS (SSL) — bez niego Chrome nie zainstaluje PWA.
- Prawo zapisu do folderu aplikacji i podfolderu `data/`.

## Wdrożenie

1. Utwórz subdomenę na hostingu i włącz SSL.
2. Wgraj całą zawartość repozytorium do folderu subdomeny
   (także `.htaccess` i folder `data/`).
3. Otwórz adres w przeglądarce i **od razu** ustaw hasło rodzinne —
   kto pierwszy otworzy stronę, ten je ustawia. Aplikacja sama utworzy
   `config.php` (hash hasła) i bazę `data/zakupy.sqlite`.
   `config.example.php` pokazuje tylko format configu; nie trzeba go kopiować.
4. Na telefonach: Chrome → adres aplikacji → hasło (raz) →
   menu ⋮ → „Zainstaluj aplikację".

## Bezpieczeństwo i kopia zapasowa

- `config.php` i baza w `data/` są zablokowane przed pobraniem (.htaccess)
  i wykluczone z repozytorium (.gitignore) — nie commituj ich.
- Kopia zapasowa = plik `data/zakupy.sqlite`.
- Zapomniane hasło: usuń `config.php` na hostingu i otwórz aplikację —
  poprosi o nowe hasło, listy w bazie zostaną.

## Aktualizacja

Wgraj nowe pliki na wierzch (bez `config.php` i `data/`) — hasło i listy
zostają. Przy zmianie plików frontendu podbij wersję `?v=` w `index.html`
oraz nazwę cache w `sw.js`, żeby telefony pobrały nową wersję.

## Licencja

Copyright (C) 2026 Michael (PROGMEDIA)

Ten program jest wolnym oprogramowaniem: możesz go rozpowszechniać
i/lub modyfikować na warunkach Powszechnej Licencji Publicznej GNU
(GNU General Public License) w wersji 3 lub — według Twojego wyboru —
dowolnej późniejszej wersji opublikowanej przez Free Software Foundation.
Pełny tekst licencji znajduje się w pliku [LICENSE](LICENSE).

Program rozpowszechniany jest w nadziei, że będzie użyteczny, ale
BEZ JAKIEJKOLWIEK GWARANCJI, nawet dorozumianej gwarancji
przydatności handlowej albo przydatności do określonego celu.
