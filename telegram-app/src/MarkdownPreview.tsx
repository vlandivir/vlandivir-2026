import { Box } from '@chakra-ui/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export default function MarkdownPreview({ text }: { text: string }) {
  return (
    <Box
      lineHeight="1.75"
      overflowWrap="anywhere"
      sx={{
        '> :first-child': { mt: 0 },
        '> :last-child': { mb: 0 },
        'h1, h2, h3, h4, h5, h6': {
          fontFamily: 'heading',
          fontWeight: 650,
          lineHeight: 1.25,
          mt: 8,
          mb: 3,
        },
        h1: {
          fontSize: { base: '2xl', md: '3xl' },
          pb: 3,
          borderBottomWidth: '1px',
          borderColor: 'shadcn.border',
        },
        h2: { fontSize: 'xl' },
        h3: { fontSize: 'lg' },
        'p, ul, ol, blockquote, pre, table': { mb: 4 },
        'ul, ol': { pl: 6 },
        ul: { listStyleType: 'disc' },
        ol: { listStyleType: 'decimal' },
        li: { my: 1 },
        'li > p': { mb: 1 },
        'li > ul, li > ol': { mb: 1 },
        '.contains-task-list': { listStyleType: 'none', pl: 0 },
        'input[type="checkbox"]': {
          mr: 2,
          accentColor: 'var(--app-primary)',
          verticalAlign: 'middle',
        },
        blockquote: {
          borderLeftWidth: '3px',
          borderColor: 'shadcn.primary',
          bg: 'shadcn.muted',
          px: 4,
          py: 3,
          borderRadius: 'md',
        },
        'blockquote > :last-child': { mb: 0 },
        code: {
          fontFamily: 'mono',
          fontSize: '0.88em',
          bg: 'shadcn.muted',
          px: 1,
          py: 0.5,
          borderRadius: 'sm',
        },
        pre: {
          bg: 'shadcn.muted',
          borderWidth: '1px',
          borderColor: 'shadcn.border',
          p: 4,
          borderRadius: 'md',
          overflowX: 'auto',
          maxW: '100%',
          whiteSpace: 'pre',
          overflowWrap: 'normal',
        },
        'pre code': { bg: 'transparent', p: 0 },
        table: { width: '100%', borderCollapse: 'collapse', fontSize: 'sm' },
        'th, td': {
          textAlign: 'start',
          borderWidth: '1px',
          borderColor: 'shadcn.border',
          px: 3,
          py: 2,
          minW: '100px',
        },
        th: { bg: 'shadcn.muted', fontWeight: 700 },
        hr: { my: 6, borderColor: 'shadcn.border' },
        img: { maxW: '100%', height: 'auto', borderRadius: 'md', my: 4 },
        a: {
          color: 'shadcn.primary',
          textDecoration: 'underline',
          textUnderlineOffset: '3px',
        },
      }}
    >
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ children, href }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
          img: ({ src, alt }) =>
            src ? (
              <img
                src={src}
                alt={alt || ''}
                loading="lazy"
                referrerPolicy="no-referrer"
              />
            ) : (
              <span>{alt}</span>
            ),
          table: ({ children }) => (
            <Box overflowX="auto" maxW="100%">
              <table>{children}</table>
            </Box>
          ),
        }}
      >
        {text}
      </Markdown>
    </Box>
  );
}
