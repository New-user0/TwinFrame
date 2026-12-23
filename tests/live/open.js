const show = () => chrome.tabs.create({ url: chrome.runtime.getURL('check.html') })
chrome.action.onClicked.addListener(show)
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') show()
})
