for (const form of document.querySelectorAll('form[data-confirm]')) {
  form.addEventListener('submit', (event) => {
    if (!confirm(form.dataset.confirm || 'Удалить файл навсегда?')) {
      event.preventDefault();
    }
  });
}
