const RUNNER_URL = chrome.runtime.getURL('runner.html');

chrome.action.onClicked.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: `${RUNNER_URL}*` });
  const existing = tabs.find((tab) => typeof tab.id === 'number');
  if (existing?.id) {
    await chrome.tabs.update(existing.id, { active: true });
    if (typeof existing.windowId === 'number') {
      await chrome.windows.update(existing.windowId, { focused: true });
    }
    return;
  }

  await chrome.tabs.create({ url: RUNNER_URL, active: true });
});
