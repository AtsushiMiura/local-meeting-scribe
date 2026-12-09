chrome.runtime.onInstalled.addListener(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch((err) => console.warn("Failed to set sidePanel behavior:", err));
  }
});

chrome.action?.onClicked.addListener(async (tab) => {
  if (tab.windowId !== undefined && chrome.sidePanel?.open) {
    try {
      await chrome.sidePanel.open({ windowId: tab.windowId });
    } catch (err) {
      console.warn("Failed to open sidePanel:", err);
    }
  }
});
