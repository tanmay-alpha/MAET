import { test, expect, signIn } from "./support/fixtures";

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
] as const;

/** Long symbols the live audit saw clipped in narrow tiles at 390 px. */
const LONG_SYMBOLS = ["EICHERMOT", "HEROMOTOCO", "HINDUNILVR", "ULTRACEMCO"];

for (const viewport of VIEWPORTS) {
  test(`heatmap at ${viewport.width}px: every tile label fits its tile`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "viewports are set explicitly; one project is enough");
    await page.setViewportSize(viewport);
    await signIn(page);
    await page.goto("/heatmap");
    // The public NIFTY 50 fallback renders until the session resolves; wait for the all-NSE map.
    await expect(page.getByText("All NSE · 50 stocks · tile area by market cap")).toBeVisible();
    const tiles = page.locator('a[href^="/stock/"][title]');
    await expect(tiles).toHaveCount(50);

    const labels = await tiles.locator(":scope > span").evaluateAll((nodes) =>
      nodes.map((node) => {
        const label = node as HTMLElement;
        const tile = label.parentElement!.getBoundingClientRect();
        const box = label.getBoundingClientRect();
        const style = getComputedStyle(label);
        return {
          text: label.textContent ?? "",
          overflow: label.scrollWidth - label.clientWidth,
          // Flex items shrink, so a too-short tile clips the text inside the label box.
          clippedVertically: label.scrollHeight > label.clientHeight + 1,
          fontSize: Number.parseFloat(style.fontSize),
          ellipsis: style.textOverflow === "ellipsis",
          weightLine: /^\d+\.\d%$/.test(label.textContent ?? ""),
          insideTile:
            box.left >= tile.left - 0.5 && box.right <= tile.right + 0.5 && box.top >= tile.top - 0.5 && box.bottom <= tile.bottom + 0.5,
        };
      }),
    );
    // Labels only where the tile is tall enough for them.
    expect(labels.length).toBeGreaterThanOrEqual(50);
    for (const label of labels.filter((entry) => !entry.weightLine)) {
      expect.soft(label.insideTile, `${label.text} stays inside its tile`).toBe(true);
      expect.soft(label.clippedVertically, `${label.text} is not cut vertically`).toBe(false);
      // Only a label that does not fit even at the minimum size may be cut, and then with an ellipsis.
      if (label.overflow > 0) {
        expect.soft(viewport.width, `${label.text} is cut on a wide screen`).toBeLessThan(1440);
        expect.soft(label.fontSize, `${label.text} shrinks to the minimum before it is cut`).toBe(7);
        expect.soft(label.ellipsis, `${label.text} is cut with an ellipsis`).toBe(true);
      }
    }
    for (const symbol of LONG_SYMBOLS) {
      // The full symbol and change stay in the accessible name and tooltip.
      const tile = page.getByRole("link", { name: new RegExp(`^${symbol} [+-]\\d+\\.\\d{2}%$`) });
      await expect(tile).toHaveAttribute("title", new RegExp(`^${symbol} \\(`));
    }
    await page.screenshot({ path: testInfo.outputPath(`heatmap-${viewport.width}.png`), fullPage: true });
  });
}
