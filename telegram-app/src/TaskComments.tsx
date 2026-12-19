import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  Alert,
  AlertIcon,
  Box,
  Button,
  Flex,
  FormControl,
  FormLabel,
  Heading,
  Stack,
  Text,
  Textarea,
} from '@chakra-ui/react';

export type TaskComment = {
  id: string;
  taskId: string;
  clientId: string;
  text: string;
  createdAt: string;
};
type Draft = { text: string; clientId: string };
export type CommentDraftMap = Record<string, Draft>;
export type CommentDraftStore = [
  CommentDraftMap,
  Dispatch<SetStateAction<CommentDraftMap>>,
];

export function TaskComments({
  taskId,
  comments = [],
  composer,
}: {
  taskId: string;
  comments?: TaskComment[];
  composer?: {
    disabled?: boolean;
    drafts: CommentDraftStore;
    add: (
      taskId: string,
      text: string,
      clientId: string,
    ) => Promise<TaskComment>;
    onAdded: (taskId: string, comment: TaskComment) => void;
  };
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [sending, setSending] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const draft = composer?.drafts[0][taskId];
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const field = fieldRef.current;
      if (!field || document.activeElement !== field) return;
      if (event.target instanceof Node && field.contains(event.target)) return;
      field.blur();
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  const sorted = [...comments].sort(
    (a, b) =>
      Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
      b.id.localeCompare(a.id),
  );
  const visible = expanded[taskId] ? sorted : sorted.slice(0, 3);

  const send = async () => {
    if (
      !composer ||
      composer.disabled ||
      !draft?.text.trim() ||
      draft.text.length > 10_000 ||
      sending
    )
      return;
    const target = taskId;
    const submitted = draft;
    setSending(target);
    setErrors((current) => ({ ...current, [target]: '' }));
    try {
      const comment = await composer.add(
        target,
        submitted.text,
        submitted.clientId,
      );
      composer.onAdded(target, comment);
      composer.drafts[1]((current) => {
        if (current[target]?.clientId !== submitted.clientId) return current;
        const next = { ...current };
        delete next[target];
        return next;
      });
    } catch (error) {
      setErrors((current) => ({
        ...current,
        [target]:
          error instanceof Error
            ? error.message
            : 'Не удалось добавить комментарий',
      }));
    } finally {
      setSending(null);
    }
  };

  return (
    <Stack as="section" aria-label="Комментарии" spacing={3}>
      <Flex align="center" gap={2}>
        <Heading as="h3" size="sm">
          Комментарии
        </Heading>
        {comments.length > 0 && (
          <Text fontSize="sm" color="shadcn.mutedForeground">
            {comments.length}
          </Text>
        )}
      </Flex>
      {!comments.length && (
        <Text fontSize="sm" color="shadcn.mutedForeground">
          Быстрые мысли и заметки по задаче.
        </Text>
      )}
      {visible.map((comment) => (
        <Box
          key={comment.id}
          borderLeft="2px solid"
          borderColor="shadcn.border"
          pl={3}
          py={1}
        >
          <Text
            as="time"
            dateTime={comment.createdAt}
            display="block"
            fontSize="xs"
            color="shadcn.mutedForeground"
            mb={1}
          >
            {new Date(comment.createdAt).toLocaleString('ru-RU', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </Text>
          <Text fontSize="sm" whiteSpace="pre-wrap" overflowWrap="anywhere">
            {comment.text}
          </Text>
        </Box>
      ))}
      {comments.length > 3 && (
        <Button
          variant="ghost"
          size="sm"
          alignSelf="start"
          aria-expanded={Boolean(expanded[taskId])}
          onClick={() =>
            setExpanded((current) => ({
              ...current,
              [taskId]: !current[taskId],
            }))
          }
        >
          {expanded[taskId]
            ? 'Свернуть'
            : `Все комментарии (${comments.length})`}
        </Button>
      )}
      {composer && (
        <>
          <FormControl>
            <FormLabel htmlFor={`comment-${taskId}`} fontSize="sm">
              Добавить комментарий
            </FormLabel>
            <Textarea
              ref={fieldRef}
              id={`comment-${taskId}`}
              placeholder="Записать мысль…"
              value={draft?.text ?? ''}
              rows={2}
              resize="vertical"
              maxLength={10_000}
              isDisabled={composer.disabled || sending === taskId}
              onChange={(event) => {
                const text = event.target.value;
                composer.drafts[1]((current) => ({
                  ...current,
                  [taskId]: { text, clientId: crypto.randomUUID() },
                }));
              }}
            />
          </FormControl>
          {errors[taskId] && (
            <Alert status="error" fontSize="sm">
              <AlertIcon />
              {errors[taskId]} Текст сохранён в поле — можно повторить отправку.
            </Alert>
          )}
          <Button
            variant="outline"
            alignSelf="end"
            size="sm"
            isLoading={sending === taskId}
            isDisabled={
              !draft?.text.trim() ||
              composer.disabled ||
              draft.text.length > 10_000 ||
              sending !== null
            }
            onClick={() => void send()}
          >
            Добавить комментарий
          </Button>
        </>
      )}
    </Stack>
  );
}
