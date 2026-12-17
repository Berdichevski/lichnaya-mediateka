import assert from 'node:assert/strict';
import test from 'node:test';
import { episodeTrackSelection } from '../lib/track-preferences.ts';

const track = (id, label, language, isDefault = false) => ({ id, label, language, isDefault });

test('episode changes preserve audio and subtitles by language and label, not local ids', () => {
  const selected = episodeTrackSelection(
    [track('audio-0', 'English', 'en', true), track('audio-1', 'LostFilm', 'ru')],
    [track('subtitle-0', 'English', 'en'), track('subtitle-1', 'Русские', 'ru')],
    'audio-1', '1',
    [track('audio-0', 'LostFilm', 'ru'), track('audio-1', 'English', 'en', true)],
    [track('subtitle-0', 'Русские', 'ru'), track('subtitle-1', 'English', 'en')],
  );
  assert.deepEqual(selected, { audioId: 'audio-0', caption: '0' });
});

test('a missing preference falls back to the new episode defaults', () => {
  const selected = episodeTrackSelection(
    [track('audio-0', 'Кубик в кубе', 'ru')],
    [track('subtitle-0', 'Русские', 'ru')],
    'audio-0', '0',
    [track('audio-0', 'Original', 'en'), track('audio-1', 'Українська', 'uk', true)],
    [track('subtitle-0', 'English', 'en'), track('subtitle-1', 'Українські', 'uk', true)],
  );
  assert.deepEqual(selected, { audioId: 'audio-1', caption: '1' });
});

test('disabled subtitles remain disabled and a unique language match survives a renamed track', () => {
  const selected = episodeTrackSelection(
    [track('audio-0', 'Русский дубляж', 'ru')], [], 'audio-0', 'off',
    [track('audio-0', 'Русская дорожка', 'ru')], [track('subtitle-0', 'Русские', 'ru', true)],
  );
  assert.deepEqual(selected, { audioId: 'audio-0', caption: 'off' });
});

test('ambiguous same-language alternatives use the episode default instead of guessing', () => {
  const selected = episodeTrackSelection(
    [track('audio-0', 'LostFilm', 'ru')], [], 'audio-0', 'off',
    [track('audio-0', 'Дубляж', 'ru'), track('audio-1', 'Профессиональный', 'ru', true)], [],
  );
  assert.deepEqual(selected, { audioId: 'audio-1', caption: 'off' });
});
