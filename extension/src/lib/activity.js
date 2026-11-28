/** Track when tabs leave the foreground across MV3 worker restarts. */

const KEY = 'tabActivity';
let pending = Promise.resolve();

// Activation events and snapshots both update the same session record.
function enqueue(operation) {
  pending = pending.catch(() => {}).then(operation);
  return pending;
}

async function loadActivity() {
  const stored = await chrome.storage.session.get(KEY);
  const state = stored && stored[KEY];
  return {
    activeByWindow: { ...state?.activeByWindow },
    inactiveSince: { ...state?.inactiveSince },
  };
}

export function recordActivation({ tabId, windowId }, now = Date.now()) {
  return enqueue(async () => {
    const state = await loadActivity();
    const previous = state.activeByWindow[windowId];
    if (previous != null && previous !== tabId) state.inactiveSince[previous] = now;
    state.activeByWindow[windowId] = tabId;
    state.inactiveSince[tabId] = now;
    await chrome.storage.session.set({ [KEY]: state });
  });
}

export function queryTrackedTabs() {
  return enqueue(async () => {
    const state = await loadActivity();
    const tabs = await chrome.tabs.query({});
    const now = Date.now();
    const ids = new Set(tabs.map((tab) => String(tab.id)));
    const activeByWindow = {};

    for (const tab of tabs) {
      if (tab.active) activeByWindow[tab.windowId] = tab.id;
    }
    for (const [windowId, previous] of Object.entries(state.activeByWindow)) {
      if (activeByWindow[windowId] !== previous && ids.has(String(previous))) {
        state.inactiveSince[previous] = now;
      }
    }
    for (const id of Object.keys(state.inactiveSince)) {
      if (!ids.has(id)) delete state.inactiveSince[id];
    }
    for (const tab of tabs) {
      const since = state.inactiveSince[tab.id];
      // Unknown tabs get a full timeout, including after install or restart.
      if (tab.active || !Number.isFinite(since) || since <= 0) {
        state.inactiveSince[tab.id] = now;
      }
    }
    state.activeByWindow = activeByWindow;
    await chrome.storage.session.set({ [KEY]: state });
    return tabs.map((tab) => ({ ...tab, inactiveSince: state.inactiveSince[tab.id] }));
  });
}
