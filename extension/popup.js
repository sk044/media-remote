(() => {
  const HOST_URL = 'https://media-remote-sk044.onrender.com';
  const extApi = globalThis.chrome || globalThis.browser;
  const openBtn = document.getElementById('btn-open');
  const statusEl = document.getElementById('status');

  async function init() {
    if (!extApi?.tabs) return;
    const ytmTabs = await extApi.tabs.query({ url: ['https://music.youtube.com/*'] });
    if (ytmTabs.length > 0) {
      statusEl.textContent = `YouTube Music tab detected (${ytmTabs.length}). Open Host Mode to pair your phone.`;
    } else {
      statusEl.textContent = 'No YouTube Music tab open yet. Open music.youtube.com and launch Host Mode.';
    }

    openBtn.addEventListener('click', async () => {
      const existing = await extApi.tabs.query({ url: [`${HOST_URL}/*`] });
      if (existing.length > 0 && typeof existing[0].id === 'number') {
        await extApi.tabs.update(existing[0].id, { active: true });
      } else {
        await extApi.tabs.create({ url: HOST_URL });
      }
      window.close();
    });
  }

  init();
})();
