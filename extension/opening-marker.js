(() => {
  // ChatGPT can clean the URL before document_idle. Capture only a fresh-chat
  // command explicitly present in the new document URL, in the isolated world.
  if (location.pathname !== '/') return;
  const query = new URLSearchParams(location.search).get('clf');
  const fragment = new URLSearchParams(location.hash.slice(1)).get('clf');
  const id = query || fragment;
  if (id && /^[a-z0-9-]{8,128}$/i.test(id) && (!query || !fragment || query === fragment)) {
    globalThis.__CLF_OPENING_MARKER__ = id;
  }
})();
