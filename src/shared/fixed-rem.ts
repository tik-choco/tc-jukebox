/** Host pages may change the root font size, so injected UI resolves rem to fixed pixels. */
export function fixedRem(css: string): string {
  return css.replace(/(\d*\.?\d+)rem\b/g, (_, value: string) => `${Number(value) * 16}px`);
}
