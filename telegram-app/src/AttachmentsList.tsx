import { lazy, Suspense, useEffect, useState } from 'react';
import {
  Alert,
  AlertIcon,
  Box,
  Button,
  Flex,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Spinner,
  Stack,
  Text,
  useToast,
} from '@chakra-ui/react';
import {
  attachmentDate,
  attachmentKind,
  attachmentSize,
  type Attachment,
} from './attachment-details';
import { fetchThumbnail } from './gtd-images';

const MarkdownPreview = lazy(() => import('./MarkdownPreview'));

function ImageThumbnail({ attachment }: { attachment: Attachment }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const request = new AbortController();
    let objectUrl: string | null = null;
    setUrl(null);
    void fetchThumbnail(attachment.id, request.signal)
      .then((blob) => {
        if (request.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        /* The file icon remains a usable fallback. */
      });
    return () => {
      request.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachment.id]);
  return url ? (
    <Box
      as="img"
      src={url}
      alt=""
      aria-hidden
      width="52px"
      height="52px"
      objectFit="cover"
      borderRadius="md"
      flexShrink={0}
      onError={() => setUrl(null)}
    />
  ) : (
    <FileIcon kind="image" />
  );
}

async function fetchAttachment(attachment: Attachment) {
  const headers = new Headers();
  const initData = window.Telegram?.WebApp?.initData;
  if (initData) headers.set('x-telegram-init-data', initData);
  const response = await fetch(`/gtd-api/attachments/${attachment.id}`, {
    headers,
    credentials: 'same-origin',
  });
  if (!response.ok) throw new Error('Не удалось загрузить файл');
  return response.blob();
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.target = '_blank';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function FileIcon({ kind }: { kind: ReturnType<typeof attachmentKind> }) {
  return (
    <Box
      aria-hidden
      flexShrink={0}
      bg="shadcn.muted"
      color="shadcn.primary"
      borderRadius="md"
      p={3}
    >
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
        <path d="M14 2v6h6" />
        {kind === 'markdown' ? (
          <>
            <path d="M7 17v-5l2.5 3 2.5-3v5M15 12v5m-2-2 2 2 2-2" />
          </>
        ) : (
          <>
            <path d="M8 13h8M8 17h5" />
          </>
        )}
      </svg>
    </Box>
  );
}

function FileMeta({ attachment }: { attachment: Attachment }) {
  const date = attachmentDate(attachment.createdAt);
  return (
    <Text
      as="span"
      display="block"
      color="shadcn.mutedForeground"
      fontSize="xs"
      lineHeight="1.5"
      mt={1}
    >
      {attachmentSize(attachment.size)}
      {date && (
        <>
          {' '}
          · Добавлен <time dateTime={attachment.createdAt!}>{date}</time>
        </>
      )}
    </Text>
  );
}

function FilePreview({
  attachment,
  onClose,
}: {
  attachment: Attachment;
  onClose: () => void;
}) {
  const kind = attachmentKind(attachment);
  const previewable = kind !== 'file';
  const [loaded, setLoaded] = useState<{
    blob: Blob;
    text: string;
    url: string;
  } | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [source, setSource] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!previewable) return;
    let cancelled = false;
    let url: string | null = null;
    setLoaded(null);
    setError('');
    void fetchAttachment(attachment)
      .then(async (blob) => {
        const text =
          kind === 'markdown' || kind === 'text' ? await blob.text() : '';
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setLoaded({ blob, text, url });
      })
      .catch(() => {
        if (!cancelled)
          setError('Не удалось загрузить файл. Попробуйте ещё раз.');
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [attachment.id, kind, previewable, attempt]);

  const download = async () => {
    setDownloading(true);
    try {
      saveBlob(
        loaded?.blob || (await fetchAttachment(attachment)),
        attachment.originalName,
      );
    } catch {
      toast({ status: 'error', title: 'Не удалось скачать файл' });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      size="4xl"
      scrollBehavior="inside"
      isCentered
    >
      <ModalOverlay />
      <ModalContent
        maxW="min(900px, calc(100vw - 24px))"
        maxH="calc(100dvh - 24px)"
        m={3}
      >
        <ModalHeader pr={14} py={4}>
          <Text fontSize="md" fontFamily="body" overflowWrap="anywhere">
            {attachment.originalName}
          </Text>
          <FileMeta attachment={attachment} />
        </ModalHeader>
        <ModalCloseButton
          aria-label="Закрыть просмотр файла"
          minW="44px"
          minH="44px"
        />
        <ModalBody px={{ base: 4, md: 8 }} py={6}>
          {error ? (
            <Stack spacing={3}>
              <Alert status="error">
                <AlertIcon />
                {error}
              </Alert>
              <Button onClick={() => setAttempt((n) => n + 1)}>
                Повторить загрузку
              </Button>
            </Stack>
          ) : previewable && !loaded ? (
            <Flex
              minH="160px"
              justify="center"
              align="center"
              role="status"
              aria-label="Загрузка файла"
            >
              <Spinner />
            </Flex>
          ) : loaded && kind === 'markdown' && !source ? (
            <Suspense fallback={<Spinner aria-label="Подготовка Markdown" />}>
              <MarkdownPreview text={loaded.text} />
            </Suspense>
          ) : loaded && (kind === 'text' || kind === 'markdown') ? (
            <Box
              as="pre"
              m={0}
              whiteSpace="pre-wrap"
              overflowWrap="anywhere"
              fontFamily="mono"
              fontSize="sm"
              lineHeight="1.7"
            >
              {loaded.text}
            </Box>
          ) : loaded && kind === 'image' ? (
            <Box
              as="img"
              src={loaded.url}
              alt={attachment.originalName}
              maxW="100%"
              maxH="65dvh"
              objectFit="contain"
              mx="auto"
            />
          ) : loaded && kind === 'video' ? (
            <Box
              as="video"
              src={loaded.url}
              controls
              playsInline
              maxW="100%"
              maxH="65dvh"
              mx="auto"
            />
          ) : (
            <Stack align="center" py={8} spacing={4}>
              <FileIcon kind={kind} />
              <Text textAlign="center" color="shadcn.mutedForeground">
                Скачайте файл, чтобы открыть его на устройстве.
              </Text>
            </Stack>
          )}
        </ModalBody>
        <ModalFooter
          gap={2}
          justifyContent="space-between"
          flexWrap="wrap"
          px={4}
          py={3}
        >
          {kind === 'markdown' ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSource((value) => !value)}
              aria-pressed={source}
            >
              {source ? 'Просмотр' : 'Исходник'}
            </Button>
          ) : (
            <Box />
          )}
          <Button
            size="sm"
            onClick={() => void download()}
            isLoading={downloading}
          >
            Скачать
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

export function AttachmentsList({
  attachments,
  compact = false,
}: {
  attachments: Attachment[];
  compact?: boolean;
}) {
  const [selected, setSelected] = useState<Attachment | null>(null);
  if (!attachments.length) return null;
  return (
    <>
      <Stack spacing={2}>
        {attachments.map((attachment) => (
          <Button
            key={attachment.id}
            variant="outline"
            width="100%"
            height="auto"
            whiteSpace="normal"
            textAlign="left"
            justifyContent="flex-start"
            fontWeight="normal"
            bg="shadcn.card"
            p={compact ? 3 : 4}
            gap={3}
            onClick={() => setSelected(attachment)}
            aria-label={`Открыть ${attachment.originalName}`}
            aria-haspopup="dialog"
          >
            {attachmentKind(attachment) === 'image' ? (
              <ImageThumbnail attachment={attachment} />
            ) : (
              <FileIcon kind={attachmentKind(attachment)} />
            )}
            <Box as="span" minW={0} flex="1">
              <Text
                as="span"
                display="block"
                fontSize="sm"
                fontWeight={650}
                overflowWrap="anywhere"
              >
                {attachment.originalName}
              </Text>
              <FileMeta attachment={attachment} />
            </Box>
            <Text
              as="span"
              aria-hidden
              color="shadcn.mutedForeground"
              fontSize="xl"
            >
              ›
            </Text>
          </Button>
        ))}
      </Stack>
      {selected && (
        <FilePreview
          key={selected.id}
          attachment={selected}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}
