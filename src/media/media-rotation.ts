export type RotationDegrees = 0 | 90 | 180 | 270;

export function turnDegrees(
  current: RotationDegrees,
  delta: 90 | -90,
): RotationDegrees {
  const next = (((current + delta) % 360) + 360) % 360;
  if (next === 90 || next === 180 || next === 270) return next;
  return 0;
}

export function parseRotations(raw: string) {
  const value: unknown = JSON.parse(raw);
  if (
    !value ||
    typeof value !== 'object' ||
    (value as { version?: unknown }).version !== 1 ||
    !(value as { items?: unknown }).items ||
    typeof (value as { items?: unknown }).items !== 'object'
  ) {
    throw new Error('Invalid rotation record');
  }
  const items = new Map<string, Exclude<RotationDegrees, 0>>();
  for (const [checksum, degrees] of Object.entries(
    (value as { items: Record<string, unknown> }).items,
  )) {
    if (
      !/^[a-f0-9]{64}$/.test(checksum) ||
      (degrees !== 90 && degrees !== 180 && degrees !== 270)
    ) {
      throw new Error('Invalid rotation record');
    }
    items.set(checksum, degrees);
  }
  return items;
}

export function serializeRotations(
  items: ReadonlyMap<string, Exclude<RotationDegrees, 0>>,
) {
  return Buffer.from(
    `${JSON.stringify({
      version: 1,
      items: Object.fromEntries(
        [...items].sort(([left], [right]) => (left < right ? -1 : 1)),
      ),
    })}\n`,
  );
}
