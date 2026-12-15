import { useEffect, useRef, useState } from 'react';
import { Button, Select, Stack, Text } from '@chakra-ui/react';
import {
  isImageFile,
  suggestImageTask,
  type ImageTaskSuggestion as Suggestion,
} from './gtd-images';

export function ImageTaskSuggestion({
  files,
  disabled,
  onSuggested,
  onBusy,
}: {
  files: File[];
  disabled: boolean;
  onSuggested: (suggestion: Suggestion) => void;
  onBusy: (busy: boolean) => void;
}) {
  const images = files.filter(isImageFile);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const suggest = async () => {
    const file = images[selected] ?? images[0];
    if (!file || loading || disabled) return;
    const request = new AbortController();
    controller.current = request;
    setLoading(true);
    setError('');
    onBusy(true);
    try {
      const result = await suggestImageTask(file, request.signal);
      if (!request.signal.aborted) onSuggested(result);
    } catch (reason) {
      if (!request.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : 'Не удалось прочитать картинку',
        );
    } finally {
      if (controller.current === request) {
        setLoading(false);
        onBusy(false);
        controller.current = null;
      }
    }
  };
  if (!images.length) return null;
  return (
    <Stack spacing={2}>
      {images.length > 1 && (
        <Select
          aria-label="Картинка для текста задачи"
          size="sm"
          value={selected}
          onChange={(event) => setSelected(Number(event.target.value))}
          isDisabled={disabled || loading}
        >
          {images.map((file, index) => (
            <option key={index} value={index}>
              {file.name}
            </option>
          ))}
        </Select>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={() => void suggest()}
        isLoading={loading}
        isDisabled={disabled || loading}
        aria-label="Составить текст задачи из картинки"
      >
        Текст из картинки
      </Button>
      {loading && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => controller.current?.abort()}
        >
          Отменить чтение
        </Button>
      )}
      <Text fontSize="xs" color="shadcn.mutedForeground">
        Получится черновик — проверьте и поправьте его перед созданием задачи.
      </Text>
      {error && (
        <Text role="alert" fontSize="sm" color="shadcn.destructive">
          {error}
        </Text>
      )}
    </Stack>
  );
}
