import { useEffect, useState } from 'react';
import {
  Box,
  Button,
  Flex,
  Grid,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  snoozeDate,
  snoozeGroups,
  snoozePreview,
  type SnoozePreset,
} from './snooze';

function SectionIcon({ kind }: { kind: string }) {
  return (
    <Box
      as="svg"
      viewBox="0 0 24 24"
      w="18px"
      h="18px"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {kind === 'hours' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 6v6l4 2" />
        </>
      ) : kind === 'days' ? (
        <>
          <rect x="3" y="5" width="18" height="16" rx="3" />
          <path d="M7 3v4m10-4v4M3 11h18m-12 5h6" />
        </>
      ) : (
        <>
          <rect x="3" y="5" width="18" height="16" rx="3" />
          <path d="M7 3v4m10-4v4M3 11h18M7 15h.01M12 15h.01M17 15h.01" />
        </>
      )}
    </Box>
  );
}
export function SnoozeDialog({
  isOpen,
  onClose,
  task,
  busy,
  onSelect,
}: {
  isOpen: boolean;
  onClose: () => void;
  task: string;
  busy: boolean;
  onSelect: (preset: SnoozePreset) => void;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!isOpen) return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, [isOpen]);
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="2xl"
      isCentered
      scrollBehavior="inside"
    >
      <ModalOverlay />
      <ModalContent
        borderRadius="2xl"
        mx={{ base: 3, md: 6 }}
        my={3}
        maxH="calc(100dvh - 24px)"
      >
        <ModalCloseButton
          minW="44px"
          minH="44px"
          aria-label="Закрыть выбор времени"
        />
        <ModalHeader pt={5} pb={4} pr={14}>
          <Text
            fontSize="xs"
            fontWeight="bold"
            letterSpacing="0.12em"
            color="shadcn.primary"
            mb={1}
          >
            ОТЛОЖИТЬ ЗАДАЧУ
          </Text>
          <Text
            as="h2"
            fontSize={{ base: '2xl', md: '3xl' }}
            fontFamily="heading"
            lineHeight="short"
          >
            Когда вернуться?
          </Text>
          <Text
            fontSize="sm"
            fontWeight="normal"
            color="shadcn.mutedForeground"
            mt={2}
            noOfLines={2}
          >
            {task}
          </Text>
        </ModalHeader>
        <ModalBody px={{ base: 4, md: 6 }} py={4}>
          <Stack spacing={5}>
            {snoozeGroups.map((group) => (
              <Box as="section" key={group.kind} aria-label={group.title}>
                <Flex
                  align="center"
                  gap={2}
                  color="shadcn.mutedForeground"
                  mb={2}
                >
                  <SectionIcon kind={group.kind} />
                  <Text as="h3" fontSize="sm" fontWeight="semibold">
                    {group.title}
                  </Text>
                </Flex>
                <Grid
                  gap={2}
                  templateColumns={`repeat(${group.kind === 'days' ? 3 : 4}, minmax(0, 1fr))`}
                >
                  {group.options.map(([preset, label]) => {
                    const preview = snoozePreview(snoozeDate(preset, now));
                    return (
                      <Button
                        key={preset}
                        variant="outline"
                        h="auto"
                        minH="64px"
                        px={1}
                        py={2}
                        whiteSpace="normal"
                        bg="shadcn.card"
                        borderRadius="lg"
                        isDisabled={busy}
                        onClick={() => onSelect(preset)}
                        aria-label={`${label} — ${preview.full}`}
                        title={preview.full}
                        _hover={{
                          bg: 'shadcn.muted',
                          borderColor: 'shadcn.primary',
                        }}
                        _active={{
                          bg: 'shadcn.muted',
                          transform: 'scale(0.97)',
                        }}
                      >
                        <Stack spacing={0.5} align="center" minW={0}>
                          <Text
                            fontSize="sm"
                            fontWeight="semibold"
                            color="shadcn.foreground"
                          >
                            {label}
                          </Text>
                          <Text
                            fontSize="xs"
                            fontWeight="normal"
                            color="shadcn.mutedForeground"
                            lineHeight="short"
                          >
                            {preview.day}
                          </Text>
                          <Text
                            fontSize="xs"
                            fontWeight="normal"
                            color="shadcn.mutedForeground"
                            lineHeight="short"
                          >
                            {preview.time}
                          </Text>
                        </Stack>
                      </Button>
                    );
                  })}
                </Grid>
              </Box>
            ))}
          </Stack>
        </ModalBody>
        <ModalFooter py={3} justifyContent="flex-start">
          <Text fontSize="xs" color="shadcn.mutedForeground">
            Время вашего устройства. Один клик — и задача отложена. Можно
            отменить.
          </Text>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

export function SnoozeUndoNotice({
  undo,
  busy,
  onUndo,
}: {
  undo: { eventId: string; content: string; until: string; deadline: number };
  busy: boolean;
  onUndo: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [undo.eventId]);
  const preview = snoozePreview(new Date(undo.until));
  return (
    <Box
      position="fixed"
      bottom="max(16px, env(safe-area-inset-bottom))"
      left={3}
      right={3}
      maxW="720px"
      mx="auto"
      zIndex="sticky"
      bg="shadcn.popover"
      borderWidth="1px"
      borderColor="shadcn.border"
      borderRadius="xl"
      shadow="md"
      overflow="hidden"
    >
      <Flex align="center" gap={3} p={4}>
        <Box flex="1" minW={0} role="status" aria-live="polite">
          <Text fontSize="sm" fontWeight="semibold">
            Отложено до {preview.day}, {preview.time}
          </Text>
          <Text fontSize="sm" color="shadcn.mutedForeground" noOfLines={1}>
            {undo.content}
          </Text>
        </Box>
        <Button
          variant="primary"
          onClick={onUndo}
          isDisabled={busy || now >= undo.deadline}
          flexShrink={0}
          aria-label="Вернуть отложенную задачу"
        >
          Вернуть
        </Button>
      </Flex>
      <Box h="3px" bg="shadcn.muted" aria-hidden="true">
        <Box
          h="full"
          bg="shadcn.primary"
          w={`${Math.max(0, Math.min(100, (undo.deadline - now) / 100))}%`}
        />
      </Box>
    </Box>
  );
}
