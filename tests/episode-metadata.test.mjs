import test from 'node:test';
import assert from 'node:assert/strict';
import { episodeNameAt, fillMissingEpisodeNames, parseKinopoiskEpisodePage, parseKinopoiskSeasons } from '../lib/episode-metadata.ts';
import { releaseEpisodeNames } from '../lib/title-metadata.ts';

test('new release names preserve commas and blank episode slots', () => {
  assert.deepEqual(releaseEpisodeNames(JSON.stringify(['Земля, вода', '', 'Финал']), 3), ['Земля, вода', 'Серия 2', 'Финал']);
  for (const value of ['{}', '[', JSON.stringify([1]), JSON.stringify(['x'.repeat(301)]), JSON.stringify(Array(131).fill('x'))]) assert.throws(() => releaseEpisodeNames(value, 2));
});

test('API names prefer Russian and use explicit season/episode numbers including gaps', () => {
  assert.deepEqual(parseKinopoiskSeasons({ items: [
    { number: 2, episodes: [{ seasonNumber: 2, episodeNumber: 3, nameRu: null, nameEn: 'Sky, sea & light' }, { seasonNumber: 2, episodeNumber: 1, nameRu: '  Возвращение  ', nameEn: 'Return' }] },
    { number: 1, episodes: [{ seasonNumber: 1, episodeNumber: 8, nameRu: 'Финал' }, { episodeNumber: 7, nameRu: null, nameEn: null }] },
  ] }), [
    { seasonNumber: 1, episodeNumber: 8, name: 'Финал' }, { seasonNumber: 2, episodeNumber: 1, name: 'Возвращение' }, { seasonNumber: 2, episodeNumber: 3, name: 'Sky, sea & light' },
  ]);
});

test('malformed and duplicate API entries cannot invent or shift episode slots', () => {
  for (const value of [null, {}, [], { items: {} }]) assert.deepEqual(parseKinopoiskSeasons(value), []);
  const entries = [{ episodeNumber: 1, nameRu: 'Первое' }, { episodeNumber: 1, nameRu: 'Дубликат' }, { episodeNumber: -1, nameRu: 'Bad' }, { episodeNumber: '2', nameRu: 'Bad' }, { episodeNumber: 2, seasonNumber: 3, nameRu: 'Wrong season' }, { episodeNumber: 3, nameRu: 'x'.repeat(301) }];
  assert.deepEqual(parseKinopoiskSeasons({ items: [{ number: 1, episodes: entries }] }), [{ seasonNumber: 1, episodeNumber: 1, name: 'Первое' }]);
});

test('public episode page parser handles season headings, dates, entities and missing names', () => {
  const html = `<h1>Название сериала</h1><h2>Сезон 1</h2><div>2025, эпизодов: 4</div>
    <div>Эпизод 1</div><div>Огонь &amp; <span>вода</span></div><div>21 апреля 2025</div>
    <div>Эпизод 2</div><div>28 апреля 2025</div>
    <div>Эпизод 3</div><div>—</div><div>5 мая 2025</div>
    <div>Эпизод 4</div><div>&#x41;ll or nothing</div><div>2025</div>
    <h2>Сезон 2</h2><div>Эпизод 1</div><div>Возвращение, часть 1</div>
    <script>Сезон 9\nЭпизод 1\nFake</script>`;
  assert.deepEqual(parseKinopoiskEpisodePage(html), [
    { seasonNumber: 1, episodeNumber: 1, name: 'Огонь & вода' }, { seasonNumber: 1, episodeNumber: 4, name: 'All or nothing' }, { seasonNumber: 2, episodeNumber: 1, name: 'Возвращение, часть 1' },
  ]);
  assert.deepEqual(parseKinopoiskEpisodePage('<title>Yandex</title><h1>Подтвердите, что вы не робот</h1>'), []);
});

test('JSON-LD episodes have explicit parent seasons and are not overwritten by visible duplicates', () => {
  const data = { '@type': 'TVSeries', containsSeason: [{ '@type': 'TVSeason', seasonNumber: 3, episode: [{ '@type': 'TVEpisode', episodeNumber: 4, name: 'Четвёртая' }] }] };
  const html = `<script type="application/ld+json">${JSON.stringify(data)}</script><h2>Сезон 3</h2><p>Эпизод 4</p><p>Duplicate</p>`;
  assert.deepEqual(parseKinopoiskEpisodePage(html), [{ seasonNumber: 3, episodeNumber: 4, name: 'Четвёртая' }]);
});

test('import fills placeholders only and matches season plus number, never list position', () => {
  const names = [{ seasonNumber: 2, episodeNumber: 1, name: 'Новый сезон' }, { seasonNumber: 1, episodeNumber: 2, name: 'Вторая' }, { seasonNumber: 1, episodeNumber: 3, name: 'Третья' }];
  const items = [{ seasonNumber: 1, episodeNumber: 1, episodeTitle: '' }, { seasonNumber: 2, episodeNumber: 1, episodeTitle: 'Серия 1' }, { seasonNumber: 1, episodeNumber: 2, episodeTitle: 'Моё название' }, { seasonNumber: 1, episodeNumber: 3, episodeTitle: '' }];
  const filled = fillMissingEpisodeNames(items, names);
  assert.equal(filled.count, 2);
  assert.deepEqual(filled.episodes.map((item) => item.episodeTitle), ['', 'Новый сезон', 'Моё название', 'Третья']);
  assert.equal(episodeNameAt(names, 1, 1), undefined);
  assert.equal(episodeNameAt(names, 2, 1), 'Новый сезон');
  assert.equal(items[1].episodeTitle, 'Серия 1');
});
