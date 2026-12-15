import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

test('Markdown preview renders GFM and rejects executable markup and URLs', async () => {
  const server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    appType: 'custom',
  });
  try {
    const { default: MarkdownPreview } = await server.ssrLoadModule(
      '/src/MarkdownPreview.tsx',
    );
    const html = renderToStaticMarkup(
      createElement(MarkdownPreview, {
        text: `# Заголовок

- [x] Готово
- [ ] Осталось

| Клиент | Статус |
| --- | --- |
| Веб | Да |

~~старое~~ и **новое**

\`\`\`js
const value = '<script>';
\`\`\`

[Документация](https://example.com)
[опасно](javascript:alert%281%29)
![опасная картинка](javascript:alert%281%29)

<script>alert('raw-html')</script>
<img src=x onerror="alert('raw-html')">
`,
      }),
    );
    assert.match(html, /<h1>Заголовок<\/h1>/);
    assert.match(html, /<table>/);
    assert.match(html, /type="checkbox"[^>]*checked=""/);
    assert.match(html, /<del>старое<\/del>/);
    assert.match(html, /<strong>новое<\/strong>/);
    assert.match(html, /<pre><code class="language-js">/);
    assert.match(html, /target="_blank" rel="noopener noreferrer"/);
    assert.doesNotMatch(html, /javascript:|onerror=|<script>|raw-html/);
  } finally {
    await server.close();
  }
});
