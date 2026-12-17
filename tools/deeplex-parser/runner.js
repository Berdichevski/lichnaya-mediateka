import {
  DEFAULT_COLLECTION_URL,
  STATE_KEY,
  exportPayload,
  isAllowedPlaybackUrl,
  isReadyResult,
  mergeResult,
  mergeSeriesEpisode,
  parseDeeplexPageUrl,
  progressPercent,
  readySourceCount,
  resultKey,
  seriesEpisodeStats,
} from './parser-core.js';

const elements = {
  collectionUrl: document.querySelector('#collectionUrl'),
  limit: document.querySelector('#limit'),
  delay: document.querySelector('#delay'),
  startButton: document.querySelector('#startButton'),
  stopButton: document.querySelector('#stopButton'),
  exportButton: document.querySelector('#exportButton'),
  clearButton: document.querySelector('#clearButton'),
  sessionBadge: document.querySelector('#sessionBadge'),
  statusTitle: document.querySelector('#statusTitle'),
  statusDetail: document.querySelector('#statusDetail'),
  progressText: document.querySelector('#progressText'),
  progressValue: document.querySelector('#progressValue'),
  totals: document.querySelector('#totals'),
  emptyState: document.querySelector('#emptyState'),
  resultList: document.querySelector('#resultList'),
};

let running = false;
let stopRequested = false;
let deeplexTabId = null;
const OVERVIEW_SETTLE_MS = 900;
const OVERVIEW_CONTROLS_TIMEOUT_MS = 15_000;
let state = {
  collectionUrl: DEFAULT_COLLECTION_URL,
  limit: 100,
  delay: 1600,
  cards: [],
  items: [],
  cursor: 0,
  status: 'idle',
  detail: '',
};

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function loadState() {
  const stored = await chrome.storage.local.get(STATE_KEY);
  if (stored[STATE_KEY]) state = { ...state, ...stored[STATE_KEY] };
  elements.collectionUrl.value = state.collectionUrl || DEFAULT_COLLECTION_URL;
  elements.limit.value = String(state.limit || 100);
  elements.delay.value = String(state.delay || 1600);
  render();
}

async function saveState(patch = {}) {
  state = { ...state, ...patch };
  await chrome.storage.local.set({ [STATE_KEY]: state });
  render();
}

function render() {
  const total = state.cards.length || state.limit || 0;
  const done = Math.min(state.cursor || 0, total);
  const ready = readySourceCount(state.items);
  const failed = state.items.reduce((count, item) => {
    if (item.kind === 'series' || item.deeplexType === 'tv') return count + seriesEpisodeStats(item).failed;
    return count + Number(item.status !== 'ready');
  }, 0);
  const labels = {
    idle: 'Готов к запуску',
    opening: 'Открываю Deeplex',
    collecting: 'Собираю карточки',
    parsing: 'Обрабатываю каталог',
    stopping: 'Останавливаю после текущего видео',
    stopped: 'Сбор остановлен',
    done: 'Сбор завершён',
    error: 'Сбор прерван',
  };

  elements.statusTitle.textContent = labels[state.status] || 'Работаю';
  elements.statusDetail.textContent = state.detail || 'Результат сохраняется после каждой карточки.';
  elements.progressText.textContent = `${done} / ${total}`;
  elements.progressValue.style.width = `${progressPercent(done, total)}%`;
  elements.totals.textContent = `Рабочих ссылок: ${ready} · Без ссылки: ${failed}`;
  elements.startButton.disabled = running;
  elements.stopButton.disabled = !running;
  elements.exportButton.disabled = state.items.length === 0;
  elements.collectionUrl.disabled = running;
  elements.limit.disabled = running;
  elements.delay.disabled = running;

  elements.emptyState.hidden = state.items.length > 0;
  elements.resultList.replaceChildren(...state.items.slice().reverse().map((item) => {
    const row = document.createElement('div');
    row.className = 'result-row';
    const index = document.createElement('span');
    index.className = 'result-index';
    index.textContent = String(Number(item.index) + 1);
    const title = document.createElement('div');
    title.className = 'result-title';
    const name = document.createElement('strong');
    name.textContent = item.title || 'Без названия';
    const note = document.createElement('span');
    const episodeStats = seriesEpisodeStats(item);
    note.textContent = item.error || (episodeStats.total
      ? `${episodeStats.ready} из ${episodeStats.total} серий со ссылками`
      : item.overviewUrl || '');
    title.append(name, note);
    const status = document.createElement('span');
    status.className = `result-status${item.status === 'ready' ? ' ready' : ''}`;
    status.textContent = item.status === 'ready' ? 'Готово' : item.status === 'partial' ? 'Частично' : 'Без ссылки';
    row.append(index, title, status);
    return row;
  }));
}

async function execute(func, args = []) {
  if (!deeplexTabId) throw new Error('Вкладка Deeplex не найдена.');
  const [result] = await chrome.scripting.executeScript({ target: { tabId: deeplexTabId }, func, args });
  return result?.result;
}

async function ensureDeeplexTab() {
  if (deeplexTabId) {
    const existing = await chrome.tabs.get(deeplexTabId).catch(() => null);
    if (existing) return existing;
  }

  const tabs = await chrome.tabs.query({ url: 'https://watch.deeplex.cc/*' });
  const existing = tabs.find((tab) => typeof tab.id === 'number');
  if (existing?.id) {
    deeplexTabId = existing.id;
    return existing;
  }

  const created = await chrome.tabs.create({ url: 'https://watch.deeplex.cc/', active: true });
  if (!created.id) throw new Error('Не удалось открыть Deeplex.');
  deeplexTabId = created.id;
  return created;
}

async function navigate(url) {
  await chrome.tabs.update(deeplexTabId, { url });
  await waitForPage((page) => page.readyState === 'complete', 45_000, 'Страница Deeplex загружается слишком долго.');
}

async function pageSummary() {
  return execute(() => ({
    href: location.href,
    readyState: document.readyState,
    title: document.title,
    heading: document.querySelector('h1')?.textContent?.trim() || '',
    body: document.body?.innerText?.slice(0, 3000) || '',
  }));
}

async function waitForPage(predicate, timeout, timeoutMessage) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    if (stopRequested) throw new Error('STOP_REQUESTED');
    try {
      last = await pageSummary();
      if (predicate(last)) return last;
    } catch {
      // Navigation briefly makes the document unavailable.
    }
    await sleep(250);
  }
  throw new Error(timeoutMessage || `Истекло время ожидания: ${last?.href || 'страница не отвечает'}`);
}

async function checkSignedIn() {
  await ensureDeeplexTab();
  await navigate(state.collectionUrl);
  const page = await waitForPage(
    (value) => value.heading || /Главная|Мое|Поиск/.test(value.body),
    30_000,
    'Не удалось открыть каталог Deeplex.',
  );
  const signedIn = !/войти|авторизац|парол/i.test(page.body) && /watch\.deeplex\.cc/.test(page.href);
  elements.sessionBadge.textContent = signedIn ? 'Сессия Deeplex активна' : 'Нужно войти в Deeplex';
  elements.sessionBadge.className = `session-badge ${signedIn ? 'ready' : 'error'}`;
  if (!signedIn) {
    await chrome.tabs.update(deeplexTabId, { active: true });
    throw new Error('Войдите в Deeplex в открытой вкладке и снова нажмите «Начать сбор».');
  }
}

async function readCards() {
  return execute(() => {
    const cards = [...document.querySelectorAll('.scroller a')]
      .filter((card) => card.querySelector('img'))
      .map((card, index) => {
        const image = card.querySelector('img');
        const textNodes = [...card.querySelectorAll('div,span')]
          .map((node) => node.textContent?.replace(/\s+/g, ' ').trim() || '')
          .filter(Boolean);
        const rating = textNodes.find((text) => /^\d+(?:[.,]\d+)?$/.test(text)) || null;
        const title = textNodes
          .filter((text) => text !== rating && !/^(?:сериал|фильм)$/i.test(text))
          .sort((a, b) => b.length - a.length)[0] || '';
        return { index, title, poster: image.currentSrc || image.src || '', rating };
      });
    return cards.filter((card, index, all) => card.title && all.findIndex((item) => item.title === card.title && item.poster === card.poster) === index);
  });
}

async function collectCards(limit) {
  let stableRounds = 0;
  let previousCount = 0;
  for (let round = 0; round < 80; round += 1) {
    const cards = await readCards();
    if (cards.length >= limit) return cards.slice(0, limit);
    stableRounds = cards.length === previousCount ? stableRounds + 1 : 0;
    if (stableRounds >= 4) return cards.slice(0, limit);
    previousCount = cards.length;
    await execute(() => {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
      const button = [...document.querySelectorAll('button')].find((item) => /показать|ещ[её]|далее/i.test(item.textContent || ''));
      if (button) button.click();
    });
    await sleep(900);
  }
  return (await readCards()).slice(0, limit);
}

async function clickCollectionCard(card, attempt) {
  return execute((target, clickAttempt) => {
    const cards = [...document.querySelectorAll('.scroller a')].filter((item) => item.querySelector('img'));
    const match = cards.find((item) => {
      const image = item.querySelector('img');
      const poster = image?.currentSrc || image?.src || '';
      const text = (item.textContent || '').replace(/\s+/g, ' ').trim();
      return (target.poster && poster === target.poster) || (target.title && text.includes(target.title));
    });
    if (!match) {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
      return false;
    }

    match.scrollIntoView({ block: 'center' });
    const rectangle = match.getBoundingClientRect();
    const centerTarget = document.elementFromPoint(
      rectangle.left + rectangle.width / 2,
      rectangle.top + Math.min(rectangle.height * 0.35, rectangle.height - 1),
    );
    const titleTarget = [...match.querySelectorAll('div,span')].find((node) => (
      (node.textContent || '').replace(/\s+/g, ' ').trim() === target.title
    ));
    const imageTarget = match.querySelector('img');
    const candidates = [centerTarget, titleTarget, imageTarget, match]
      .filter((node, index, all) => node && match.contains(node) && all.indexOf(node) === index);
    const clickable = candidates[Math.min(clickAttempt, candidates.length - 1)] || match;

    if (clickAttempt < 2 && typeof clickable.click === 'function') {
      clickable.click();
      return true;
    }

    const eventInit = { bubbles: true, cancelable: true, composed: true, view: window };
    if (typeof PointerEvent === 'function') {
      clickable.dispatchEvent(new PointerEvent('pointerdown', { ...eventInit, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    }
    clickable.dispatchEvent(new MouseEvent('mousedown', eventInit));
    if (typeof PointerEvent === 'function') {
      clickable.dispatchEvent(new PointerEvent('pointerup', { ...eventInit, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    }
    clickable.dispatchEvent(new MouseEvent('mouseup', eventInit));
    clickable.dispatchEvent(new MouseEvent('click', eventInit));
    return true;
  }, [card, attempt]);
}

async function openCard(card) {
  if (parseDeeplexPageUrl(state.collectionUrl)) {
    await navigate(state.collectionUrl);
    const page = await waitForPage(
      (value) => /^https:\/\/watch\.deeplex\.cc\/ov\/(movie|tv)\/\d+/.test(value.href) && Boolean(value.heading),
      25_000,
      'Карточка фильма или сериала не открылась.',
    );
    await sleep(OVERVIEW_SETTLE_MS);
    await waitForOverviewControls();
    return page;
  }

  for (let attempt = 0; attempt < 4; attempt += 1) {
    await navigate(state.collectionUrl);
    let clicked = false;
    for (let round = 0; round < 20 && !clicked; round += 1) {
      clicked = await clickCollectionCard(card, attempt).catch(() => false);
      if (!clicked) await sleep(500);
    }
    if (!clicked) throw new Error('Карточка исчезла из коллекции.');

    try {
      const page = await waitForPage(
        (value) => /^https:\/\/watch\.deeplex\.cc\/ov\/(movie|tv)\/\d+/.test(value.href) && Boolean(value.heading),
        attempt === 3 ? 15_000 : 5_000,
        'Карточка фильма или сериала не открылась.',
      );
      await sleep(OVERVIEW_SETTLE_MS);
      await waitForOverviewControls();
      return page;
    } catch (error) {
      if (error instanceof Error && error.message === 'STOP_REQUESTED') throw error;
      if (attempt === 3) throw error;
    }
  }

  throw new Error('Карточка фильма или сериала не открылась.');
}

async function waitForOverviewControls() {
  const deadline = Date.now() + OVERVIEW_CONTROLS_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (stopRequested) throw new Error('STOP_REQUESTED');
    const ready = await execute(() => {
      const type = new URL(location.href).pathname.match(/^\/ov\/(movie|tv)\/\d+/)?.[1];
      if (!type) return false;
      const labels = [...document.querySelectorAll('button')]
        .map((button) => (button.textContent || '').replace(/\s+/g, ' ').trim());
      return type === 'tv'
        ? labels.some((label) => /^Показать все$/i.test(label))
          || Boolean([...document.querySelectorAll('h3')].find((heading) => /^Сезон\s+\d+$/i.test((heading.textContent || '').trim()))?.parentElement?.parentElement?.querySelector('.img__container'))
        : labels.some((label) => /^Смотреть$/i.test(label));
    }).catch(() => false);
    if (ready) return;
    await sleep(250);
  }
  throw new Error('Элементы просмотра не успели загрузиться за 15 секунд.');
}

async function extractDetails(card) {
  return execute((fallback) => {
    const info = document.querySelector('.main__info') || document.body;
    const href = location.href;
    const match = new URL(href).pathname.match(/^\/ov\/(movie|tv)\/(\d+)/);
    const descriptionRoot = info.querySelector('.description') || info;
    const directSpans = [...descriptionRoot.querySelectorAll(':scope > span')]
      .map((node) => (node.textContent || '').replace(/\s+/g, ' ').trim())
      .filter((text) => text.length >= 50)
      .sort((a, b) => b.length - a.length);
    const leafTexts = [...document.querySelectorAll('body *')]
      .filter((node) => node.children.length === 0)
      .map((node) => (node.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const ratingAfter = (label) => {
      const index = leafTexts.findIndex((text) => text.toLocaleLowerCase('ru-RU') === label.toLocaleLowerCase('ru-RU'));
      if (index < 0) return null;
      const value = leafTexts.slice(index + 1, index + 5).find((text) => /^\d+(?:[.,]\d+)?$/.test(text));
      return value ? Number(value.replace(',', '.')) : null;
    };
    const metaText = [...descriptionRoot.querySelectorAll('div > span')]
      .map((node) => (node.textContent || '').replace(/\s+/g, ' ').trim())
      .find((text) => /,/.test(text) && !/^В ролях:/i.test(text)) || '';
    const yearMatch = metaText.match(/(?:^|\D)((?:19|20)\d{2})(?:\D|$)/);
    return {
      index: fallback.index,
      title: (info.querySelector('h1')?.textContent || fallback.title || '').replace(/\s+/g, ' ').trim(),
      originalTitle: (info.querySelector('h4')?.textContent || '').replace(/\s+/g, ' ').trim() || null,
      description: directSpans[0] || null,
      year: yearMatch ? Number(yearMatch[1]) : null,
      genre: null,
      rating: ratingAfter('Кинопоиск') ?? (fallback.rating ? Number(String(fallback.rating).replace(',', '.')) : null),
      imdbRating: ratingAfter('IMDB'),
      poster: info.querySelector('.first img')?.currentSrc || info.querySelector('.first img')?.src || fallback.poster || null,
      meta: metaText || null,
      deeplexType: match?.[1] || null,
      deeplexId: match?.[2] || null,
      overviewUrl: href,
    };
  }, [card]);
}

async function startPlayback() {
  const deadline = Date.now() + OVERVIEW_CONTROLS_TIMEOUT_MS;
  let clicked = false;
  while (!clicked && Date.now() < deadline) {
    clicked = await execute(() => {
      const root = document.querySelector('.main__info') || document.body;
      const buttons = [...root.querySelectorAll('button')];
      const button = buttons.find((item) => {
        const label = (item.textContent || '').replace(/\s+/g, ' ').trim();
        return /^Смотреть$/i.test(label) || /^Сезон \d+, серия \d+$/i.test(label);
      });
      if (!button) return false;
      button.click();
      return true;
    }).catch(() => false);
    if (!clicked) await sleep(250);
  }
  if (!clicked) throw new Error('Кнопка просмотра не загрузилась за 15 секунд.');

  return waitForPlaybackSource();
}

async function waitForPlaybackSource() {
  const deadline = Date.now() + 45_000;
  let triedDialog = false;
  while (Date.now() < deadline) {
    if (stopRequested) throw new Error('STOP_REQUESTED');
    const playback = await execute(() => {
      const video = document.querySelector('video');
      return {
        href: location.href,
        src: video?.currentSrc || video?.src || '',
        duration: Number.isFinite(video?.duration) ? video.duration : null,
        body: document.body?.innerText?.slice(0, 1600) || '',
      };
    }).catch(() => null);
    if (playback?.src && isAllowedPlaybackUrl(playback.src)) return playback;
    if (playback && /недоступ|не найден|ошиб|нет источ|скоро/i.test(playback.body)) {
      throw new Error('Deeplex не выдал доступный видеоисточник.');
    }
    if (!triedDialog && playback && !/\/watch\/(movie|tv)\/\d+/.test(playback.href)) {
      triedDialog = await execute(() => {
        const visibleButtons = [...document.querySelectorAll('[role="dialog"] button, .ant-modal button')]
          .filter((button) => button.getBoundingClientRect().width > 0 && button.getBoundingClientRect().height > 0);
        const confirm = visibleButtons.find((button) => /смотреть|продолжить|запустить|выбрать/i.test(button.textContent || ''));
        if (!confirm) return false;
        confirm.click();
        return true;
      }).catch(() => false);
    }
    await sleep(350);
  }
  throw new Error('Видеоисточник не появился за 45 секунд.');
}

async function validatePlayback(url) {
  if (!isAllowedPlaybackUrl(url)) return { ok: false, status: 0 };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    let response = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: controller.signal });
    if (response.status === 405) {
      response = await fetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        redirect: 'follow',
        signal: controller.signal,
      });
    }
    return { ok: response.ok, status: response.status, contentType: response.headers.get('content-type') };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timeout);
  }
}

async function openEpisodePicker() {
  const deadline = Date.now() + 12_000;
  let clicked = false;
  while (Date.now() < deadline) {
    if (!clicked) {
      clicked = await execute(() => {
        if (document.querySelector('[role="dialog"] h3, .ant-modal h3')) return true;
        const button = [...document.querySelectorAll('button')]
          .find((item) => /^Показать все$/i.test((item.textContent || '').replace(/\s+/g, ' ').trim()));
        if (!button) {
          return Boolean([...document.querySelectorAll('h3')]
            .find((heading) => /^Сезон\s+\d+$/i.test((heading.textContent || '').trim()))
            ?.parentElement?.parentElement?.querySelector('.img__container'));
        }
        button.click();
        return true;
      }).catch(() => false);
    }
    const ready = await execute(() => {
      const root = document.querySelector('[role="dialog"], .ant-modal') || document;
      return Boolean([...root.querySelectorAll('h3')]
        .find((heading) => /^Сезон\s+\d+$/i.test((heading.textContent || '').trim()))
        ?.parentElement?.parentElement?.querySelector('.img__container'));
    }).catch(() => false);
    if (ready) return;
    await sleep(200);
  }
  throw new Error('Список сезонов не загрузился за 12 секунд.');
}

async function readSeriesEpisodes() {
  return execute(() => {
    const root = document.querySelector('[role="dialog"], .ant-modal') || document;
    const result = [];
    for (const heading of root.querySelectorAll('h3')) {
      const seasonMatch = (heading.textContent || '').replace(/\s+/g, ' ').trim().match(/^Сезон\s+(\d+)$/i);
      if (!seasonMatch) continue;
      const seasonNumber = Number(seasonMatch[1]);
      const section = heading.parentElement?.parentElement;
      if (!section) continue;
      const cards = [...section.querySelectorAll('.img__container')]
        .map((image) => image.parentElement)
        .filter(Boolean);
      for (const card of cards) {
        const leaves = [...card.querySelectorAll('*')]
          .filter((node) => node.children.length === 0)
          .map((node) => (node.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean);
        const label = leaves.find((text) => /^\d+\s*\.\s*\S/.test(text));
        const episodeMatch = label?.match(/^(\d+)\s*\.\s*(.+)$/);
        if (!episodeMatch) continue;
        const releaseDate = leaves.find((text) => /^\d{4}-\d{2}-\d{2}$/.test(text)) || null;
        const description = leaves
          .filter((text) => text !== label && text !== releaseDate)
          .sort((a, b) => b.length - a.length)[0] || null;
        const image = card.querySelector('img');
        result.push({
          seasonNumber,
          episodeNumber: Number(episodeMatch[1]),
          episodeTitle: episodeMatch[2].trim(),
          releaseDate,
          description,
          still: image?.currentSrc || image?.src || null,
          status: 'queued',
        });
      }
    }
    return result.filter((episode, index, all) => all.findIndex((item) => (
      item.seasonNumber === episode.seasonNumber && item.episodeNumber === episode.episodeNumber
    )) === index).sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);
  });
}

async function openSeriesEpisode(overviewUrl, episode) {
  await navigate(overviewUrl);
  await waitForPage(
    (page) => /^https:\/\/watch\.deeplex\.cc\/ov\/tv\/\d+/.test(page.href) && Boolean(page.heading),
    20_000,
    'Страница сериала не открылась.',
  );
  await sleep(OVERVIEW_SETTLE_MS);
  await openEpisodePicker();
  const clicked = await execute((target) => {
    const root = document.querySelector('[role="dialog"], .ant-modal') || document;
    const heading = [...root.querySelectorAll('h3')].find((item) => {
      const match = (item.textContent || '').replace(/\s+/g, ' ').trim().match(/^Сезон\s+(\d+)$/i);
      return match && Number(match[1]) === target.seasonNumber;
    });
    const section = heading?.parentElement?.parentElement;
    if (!section) return false;
    const card = [...section.querySelectorAll('.img__container')]
      .map((image) => image.parentElement)
      .find((item) => {
        const labels = [...item.querySelectorAll('*')]
          .filter((node) => node.children.length === 0)
          .map((node) => (node.textContent || '').replace(/\s+/g, ' ').trim());
        return labels.some((label) => Number(label.match(/^(\d+)\s*\./)?.[1]) === target.episodeNumber);
      });
    if (!card) return false;
    card.scrollIntoView({ block: 'center' });
    card.click();
    return true;
  }, [episode]);
  if (!clicked) throw new Error(`Не удалось открыть сезон ${episode.seasonNumber}, серию ${episode.episodeNumber}.`);
  return waitForPlaybackSource();
}

async function attachEpisodeSource(details, episode) {
  const playback = await openSeriesEpisode(details.overviewUrl, episode);
  const validation = await validatePlayback(playback.src);
  return {
    ...episode,
    directUrl: playback.src,
    contentPath: new URL(playback.href).pathname,
    durationSeconds: playback.duration,
    contentType: validation.contentType || null,
    checkedAt: new Date().toISOString(),
    status: 'ready',
    urlCheck: validation.ok ? 'ok' : 'unconfirmed',
    error: null,
  };
}

async function parseSeries(details, parsed) {
  await openEpisodePicker();
  const discovered = await readSeriesEpisodes();
  if (!discovered.length) throw new Error('У сериала не найдены сезоны и серии.');

  const existing = state.items.find((item) => resultKey(item) === resultKey({ ...details, ...parsed }));
  const releaseYear = discovered
    .map((episode) => Number(String(episode.releaseDate || '').slice(0, 4)))
    .filter((year) => Number.isInteger(year) && year >= 1900 && year <= 2100)
    .sort((a, b) => a - b)[0] || null;
  let series = {
    ...existing,
    ...details,
    ...parsed,
    year: releaseYear ?? details.year,
    status: 'processing',
    seasons: existing?.seasons ?? [],
    checkedAt: new Date().toISOString(),
    error: null,
  };
  for (const episode of discovered) {
    const current = series.seasons
      .find((season) => Number(season.seasonNumber) === episode.seasonNumber)
      ?.episodes?.find((item) => Number(item.episodeNumber) === episode.episodeNumber);
    series.seasons = mergeSeriesEpisode(series.seasons, { ...episode, ...current });
  }
  await saveState({ items: mergeResult(state.items, series) });

  const allEpisodes = series.seasons.flatMap((season) => season.episodes);
  for (const episode of allEpisodes) {
    if (episode.status === 'ready' && isAllowedPlaybackUrl(episode.directUrl)) continue;
    if (stopRequested) throw new Error('STOP_REQUESTED');
    await saveState({
      status: 'parsing',
      detail: `${details.title}: сезон ${episode.seasonNumber}, серия ${episode.episodeNumber} из ${allEpisodes.length}`,
    });
    let completed;
    try {
      completed = await attachEpisodeSource(details, episode);
    } catch (error) {
      if (error instanceof Error && error.message === 'STOP_REQUESTED') throw error;
      completed = {
        ...episode,
        checkedAt: new Date().toISOString(),
        status: 'unavailable',
        error: error instanceof Error ? error.message : 'Неизвестная ошибка.',
      };
    }
    series = {
      ...series,
      seasons: mergeSeriesEpisode(series.seasons, completed),
      checkedAt: new Date().toISOString(),
    };
    await saveState({ items: mergeResult(state.items, series) });
    if (!stopRequested) await sleep(state.delay);
  }

  const stats = seriesEpisodeStats(series);
  return {
    ...series,
    status: stats.ready === stats.total ? 'ready' : stats.ready > 0 ? 'partial' : 'unavailable',
    error: stats.failed ? `Без ссылки: ${stats.failed} из ${stats.total} серий.` : null,
    checkedAt: new Date().toISOString(),
  };
}

async function parseCard(card) {
  await openCard(card);
  const details = await extractDetails(card);
  const parsed = parseDeeplexPageUrl(details.overviewUrl);
  if (!parsed) throw new Error('Не удалось определить ID фильма.');
  if (parsed.kind === 'series') return parseSeries(details, parsed);
  const playback = await startPlayback();
  const validation = await validatePlayback(playback.src);
  return {
    ...details,
    ...parsed,
    directUrl: playback.src,
    contentPath: new URL(playback.href).pathname,
    durationSeconds: playback.duration,
    contentType: validation.contentType || null,
    checkedAt: new Date().toISOString(),
    status: 'ready',
    urlCheck: validation.ok ? 'ok' : 'unconfirmed',
  };
}

async function run() {
  if (running) return;
  running = true;
  stopRequested = false;
  const collectionUrl = elements.collectionUrl.value.trim();
  const limit = Math.max(1, Math.min(1000, Number(elements.limit.value) || 100));
  const delay = Math.max(500, Math.min(30_000, Number(elements.delay.value) || 1600));

  try {
    const parsedUrl = new URL(collectionUrl);
    if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== 'watch.deeplex.cc') {
      throw new Error('Укажите коллекцию или карточку на watch.deeplex.cc.');
    }
    const settingsChanged = collectionUrl !== state.collectionUrl || limit !== state.limit;
    await saveState({
      collectionUrl,
      limit,
      delay,
      cards: settingsChanged ? [] : state.cards,
      items: settingsChanged ? [] : state.items,
      cursor: settingsChanged ? 0 : state.cursor,
      status: 'opening',
      detail: 'Проверяю авторизованную сессию Chrome…',
    });
    await checkSignedIn();

    if (!state.cards.length) {
      const directTarget = parseDeeplexPageUrl(collectionUrl);
      await saveState({
        status: 'collecting',
        detail: directTarget ? 'Читаю карточку фильма или сериала…' : `Загружаю до ${limit} карточек из коллекции…`,
      });
      let cards;
      if (directTarget) {
        await sleep(OVERVIEW_SETTLE_MS);
        await waitForOverviewControls();
        const details = await extractDetails({ index: 0, title: '', poster: '', rating: null });
        cards = [{ index: 0, title: details.title, poster: details.poster, rating: details.rating }];
      } else {
        cards = await collectCards(limit);
      }
      if (!cards.length) throw new Error('Не найдены карточки фильмов или сериалов.');
      await saveState({ cards, cursor: 0, detail: `Найдено карточек: ${cards.length}.` });
    }

    if (state.cursor >= state.cards.length) {
      const retryCursor = state.cards.findIndex((card) => {
        const existing = state.items.find((item) => Number(item.index) === Number(card.index));
        return !isReadyResult(existing);
      });
      if (retryCursor >= 0) {
        await saveState({ cursor: retryCursor, detail: 'Повторяю карточки, для которых ссылка не была получена…' });
      }
    }

    for (let index = state.cursor; index < state.cards.length; index += 1) {
      if (stopRequested) break;
      const card = state.cards[index];
      const existing = state.items.find((item) => Number(item.index) === Number(card.index));
      if (isReadyResult(existing)) {
        await saveState({ cursor: index + 1 });
        continue;
      }
      await saveState({ status: 'parsing', detail: `${index + 1} из ${state.cards.length}: ${card.title}` });
      let item;
      try {
        item = await parseCard(card);
      } catch (error) {
        if (error instanceof Error && error.message === 'STOP_REQUESTED') throw error;
        item = {
          ...card,
          checkedAt: new Date().toISOString(),
          status: 'unavailable',
          error: error instanceof Error ? error.message : 'Неизвестная ошибка.',
        };
      }
      await saveState({ items: mergeResult(state.items, item), cursor: index + 1 });
      if (!stopRequested) await sleep(delay);
    }

    await saveState({
      status: stopRequested ? 'stopped' : 'done',
      detail: stopRequested
        ? 'Результат сохранён. Повторный запуск продолжит с этого места.'
        : 'Каталог обработан. JSON готов к загрузке в RenFlix.',
    });
  } catch (error) {
    const stopped = error instanceof Error && error.message === 'STOP_REQUESTED';
    await saveState({
      status: stopped ? 'stopped' : 'error',
      detail: stopped ? 'Результат сохранён. Можно продолжить позже.' : (error instanceof Error ? error.message : 'Неизвестная ошибка.'),
    });
  } finally {
    running = false;
    stopRequested = false;
    render();
  }
}

async function clearResults() {
  if (running) return;
  state = {
    collectionUrl: elements.collectionUrl.value.trim() || DEFAULT_COLLECTION_URL,
    limit: Math.max(1, Number(elements.limit.value) || 100),
    delay: Math.max(500, Number(elements.delay.value) || 1600),
    cards: [],
    items: [],
    cursor: 0,
    status: 'idle',
    detail: 'Результат очищен. Можно начать новый сбор.',
  };
  await chrome.storage.local.set({ [STATE_KEY]: state });
  render();
}

function downloadResults() {
  const payload = exportPayload(state);
  const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `renflix-deeplex-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

elements.startButton.addEventListener('click', run);
elements.stopButton.addEventListener('click', async () => {
  stopRequested = true;
  await saveState({ status: 'stopping', detail: 'Текущая карточка будет завершена, затем парсер остановится.' });
});
elements.exportButton.addEventListener('click', downloadResults);
elements.clearButton.addEventListener('click', clearResults);

await loadState();
