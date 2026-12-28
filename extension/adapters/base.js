export function createUnavailableState(reason = 'NO_MEDIA_TAB') {
  return {
    available: false,
    adapter: null,
    reason,
    title: '',
    artist: '',
    artwork: '',
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: 1,
    muted: false,
    updatedAt: Date.now(),
  };
}

export function createAdapterRegistry(adapters = []) {
  return {
    findForUrl(url) {
      if (typeof url !== 'string') return null;
      return adapters.find((adapter) => adapter.matches(url)) || null;
    },
  };
}
