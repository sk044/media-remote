export function selectBestMediaTab(tabs) {
  if (!Array.isArray(tabs) || tabs.length === 0) return null;

  const available = tabs.filter((entry) => entry && entry.state && entry.state.available === true);
  if (available.length === 0) return null;

  available.sort((a, b) => {
    const aPlaying = a.state.isPlaying ? 1 : 0;
    const bPlaying = b.state.isPlaying ? 1 : 0;
    if (bPlaying !== aPlaying) return bPlaying - aPlaying;
    return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
  });

  return { tabId: available[0].tabId, state: available[0].state };
}
