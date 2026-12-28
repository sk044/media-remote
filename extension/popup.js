(() => {
  const extApi = globalThis.chrome || globalThis.browser;
  const statusEl = document.getElementById('status');
  const btnEl = document.getElementById('btn-enable');
  const feedbackEl = document.getElementById('feedback');

  function isLocalOrLanHost(host) {
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    );
  }

  function setStatus(prefix, highlight = '', suffix = '') {
    statusEl.replaceChildren();
    statusEl.append(document.createTextNode(prefix));
    if (highlight) {
      const strong = document.createElement('strong');
      strong.textContent = highlight;
      statusEl.append(strong);
    }
    if (suffix) {
      statusEl.append(document.createTextNode(suffix));
    }
  }

  function showFeedback(text, isError = false) {
    feedbackEl.textContent = text;
    feedbackEl.className = isError ? 'msg error' : 'msg';
    feedbackEl.hidden = false;
  }

  async function init() {
    if (!extApi?.tabs) return;
    const [tab] = await extApi.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) {
      statusEl.textContent = 'Open your Media Remote webapp tab to enable LAN access.';
      return;
    }

    let url;
    try {
      url = new URL(tab.url);
    } catch {
      statusEl.textContent = 'Unsupported page URL.';
      return;
    }

    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
      setStatus('Active automatically on ', url.origin, '.');
      btnEl.textContent = 'Already enabled on localhost';
      btnEl.disabled = true;
      return;
    }

    if (!isLocalOrLanHost(url.hostname)) {
      setStatus('Only local and same-Wi-Fi LAN Media Remote pages can be enabled here.');
      btnEl.disabled = true;
      return;
    }

    const originPattern = `${url.origin}/*`;
    const alreadyGranted = await extApi.permissions.contains({ origins: [originPattern] });

    if (alreadyGranted) {
      setStatus('Enabled for ', url.origin, '.');
      btnEl.textContent = 'Reconnect bridge on this tab';
      btnEl.disabled = false;
    } else {
      setStatus('Allow Media Remote Bridge on ', url.origin, '?');
      btnEl.disabled = false;
    }

    btnEl.addEventListener('click', async () => {
      try {
        const granted = alreadyGranted || (await extApi.permissions.request({ origins: [originPattern] }));
        if (!granted) {
          showFeedback('Permission was not granted.', true);
          return;
        }

        const scriptId = `lan-${url.hostname.replace(/[^a-z0-9]/gi, '-')}-${url.port || '80'}`;
        try {
          await extApi.scripting.unregisterContentScripts({ ids: [scriptId] });
        } catch {
          // Not registered yet.
        }
        await extApi.scripting.registerContentScripts([
          {
            id: scriptId,
            matches: [originPattern],
            js: ['content-webapp.js'],
            runAt: 'document_idle',
            persistAcrossSessions: true,
          },
        ]);
        await extApi.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content-webapp.js'],
        });

        setStatus('Enabled for ', url.origin, '.');
        btnEl.textContent = 'Connected!';
        btnEl.disabled = true;
        showFeedback('Bridge connected to this LAN tab.');
      } catch (err) {
        showFeedback(err instanceof Error ? err.message : String(err), true);
      }
    });
  }

  init();
})();
