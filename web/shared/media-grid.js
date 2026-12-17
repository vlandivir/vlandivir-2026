for (const image of document.querySelectorAll('[data-media-thumb]')) {
  const fallback = () => {
    image.hidden = true;
  };
  image.addEventListener('error', fallback, { once: true });
  if (image.complete && !image.naturalWidth) fallback();
}
