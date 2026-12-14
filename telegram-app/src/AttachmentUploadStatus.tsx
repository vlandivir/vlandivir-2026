import { Button, Progress, Stack, Text } from '@chakra-ui/react';
import type { useAttachmentUpload } from './useAttachmentUpload';
export function AttachmentUploadStatus({
  upload,
  onRetry,
}: {
  upload: ReturnType<typeof useAttachmentUpload>;
  onRetry?: () => void;
}) {
  const { state } = upload;
  if (state.status === 'idle') return null;
  const stage = state.progress?.stage;
  return (
    <Stack spacing={2} role="status" aria-live="polite">
      {state.progress?.filename && (
        <Text fontSize="sm" overflowWrap="anywhere">
          {state.progress.filename}
        </Text>
      )}
      {state.status === 'busy' && (
        <>
          <Progress
            size="sm"
            value={state.progress?.percent}
            isIndeterminate={state.progress?.percent === undefined}
            aria-label="Загрузка вложения"
          />
          <Text fontSize="sm" color="shadcn.mutedForeground">
            {stage === 'finishing'
              ? 'Завершаем прикрепление…'
              : stage === 'uploading'
                ? `Загрузка${state.progress?.percent !== undefined ? ` · ${state.progress.percent}%` : '…'}`
                : 'Подготовка файла…'}
          </Text>
          {stage !== 'finishing' && (
            <Button
              size="sm"
              variant="ghost"
              alignSelf="start"
              onClick={upload.cancel}
            >
              Отменить загрузку
            </Button>
          )}
        </>
      )}
      {state.status === 'failed' && (
        <Text fontSize="sm" color="shadcn.destructive">
          {state.error}
        </Text>
      )}
      {state.status === 'cancelled' && (
        <Text fontSize="sm" color="shadcn.mutedForeground">
          Загрузка отменена
        </Text>
      )}
      {state.status === 'done' && (
        <Text fontSize="sm" color="shadcn.mutedForeground">
          Файлы прикреплены
        </Text>
      )}
      {upload.canRetry && onRetry && (
        <Button size="sm" variant="outline" alignSelf="start" onClick={onRetry}>
          Повторить загрузку
        </Button>
      )}
    </Stack>
  );
}
