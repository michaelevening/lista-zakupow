<?php
// Przykładowy config — NIE musisz go kopiować ręcznie.
// Przy pierwszym otwarciu aplikacji sama utworzy config.php
// z hashem ustawionego hasła rodzinnego.
// Ten plik pokazuje tylko format, gdyby trzeba było odtworzyć config ręcznie:
// 'password_hash' generuje się funkcją password_hash('twoje-haslo', PASSWORD_DEFAULT).
return [
    'password_hash' => 'TUTAJ_HASH_WYGENEROWANY_PRZEZ_password_hash',
    'created_at' => '2026-12-26T00:00:00+01:00',
];
