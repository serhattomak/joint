import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file) => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');

describe('popup / options ayrımı', () => {
  it('popup ayar formlarını taşımaz, options taşır', () => {
    const popup = read('popup.html');
    const options = read('options.html');

    expect(popup).not.toContain('id="endpoint"');
    expect(popup).not.toContain('id="token"');
    expect(popup).not.toContain('id="capture-toggle"');
    expect(popup).not.toContain('id="menuCard"');
    expect(popup).toContain('id="open-settings"');
    expect(popup).toContain('id="permBannerText"');

    expect(options).toContain('id="endpoint"');
    expect(options).toContain('id="token"');
    expect(options).toContain('id="capture-enabled"');
    expect(options).toContain('id="menus-enabled"');
    expect(options).toContain('id="sniff-enabled"');
    expect(options).toContain('id="capture-permission"');
  });

  it('iki sayfa da ortak ui.css kullanır; popup satır içi stil taşımaz', () => {
    const popup = read('popup.html');
    const options = read('options.html');
    const css = read('ui.css');

    expect(popup).toContain('href="ui.css"');
    expect(options).toContain('href="ui.css"');
    expect(popup).not.toContain('<style>');
    expect(css).toContain('--color-primary');
    expect(css).toContain('.icon-btn');
    expect(css).toContain('.dl-badge[data-tone="error"]');
  });

  it('popup hızlı eylemleri korur, durum satırı vardır', () => {
    const popup = read('popup.html');
    for (const id of ['collect', 'download', 'sync-cookies', 'sniffCard', 'status', 'pendingChip']) {
      expect(popup).toContain(`id="${id}"`);
    }
  });
});
