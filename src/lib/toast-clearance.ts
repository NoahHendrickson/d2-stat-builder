/** Space kept between the apply card and the toast stack. */
const TOAST_GAP_PX = 12;

/**
 * How far the toast stack must rise to clear the apply card: the card's height plus a
 * gap when the card sits under the toast column, else 0. On a wide screen the card
 * (bottom-left of the main column) is beside the centred toasts, and lifting them by a
 * tall card left them floating mid-screen. `toasts` is null when the toast column isn't
 * mounted, which lifts to be safe.
 */
export function toastLiftPx(
  card: Pick<DOMRect, "left" | "right" | "height">,
  toasts: Pick<DOMRect, "left" | "right"> | null,
): number {
  const beside =
    toasts !== null &&
    (card.right + TOAST_GAP_PX <= toasts.left || toasts.right + TOAST_GAP_PX <= card.left);
  return beside ? 0 : card.height + TOAST_GAP_PX;
}
