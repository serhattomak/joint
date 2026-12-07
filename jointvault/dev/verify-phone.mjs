/*
 * Telefon erişimi sondası — üretim kodu DEĞİL.
 *
 * NE KANITLAR (Telefon erişimi v1):
 *   1. Erişim kapalıyken eşleşme reddedilir; köprü yalnız 127.0.0.1'de dinler.
 *   2. Açılınca köprü 0.0.0.0'da dinlemeye başlar (yeniden başlatma YOK).
 *   3. QR bilgisi kod + adres + SVG üretir; kod tek kullanımdır.
 *   4. Token kapsamı ayrıdır: eklenti token'ı /phone/*'a, cihaz token'ı eklenti
 *      rotalarına giremez.
 *   5. Dosya yüklemesi akışla diske yazılır; ad çakışmasında (2) alır.
 *   6. Transfer listesinde görünür; tamamlanan dosya Range ile indirilebilir.
 *   7. Düz dosya linki (yerel HTTP fixture, dış ağ YOK) Telefon/ altına iner.
 *   8. HTML sayfası linki turbo'ya düşmez; sayfa dosyası yazılmaz.
 *   9. Cihaz iptali sonrası eski token 401 döner.
 *
 *   npm run verify:phone            # uygulama CDP ile açıkken
 */
import { execSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { OUT_DIR, endProbe, ensureOutDir, waitForCdp } from './lib/browser.mjs';

const CDP = process.env.JV_CDP ?? 'http://127.0.0.1:9222';
const BRIDGE = 'http://127.0.0.1:48120';
const APPDATA = join(process.env.APPDATA ?? '', 'com.joint.vault');
const PORT = 48120;
const DEVICE_NAME = 'verify-phone';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

const bridgeReady = async (timeoutMs = 20_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(`${BRIDGE}/`, { redirect: 'manual' });
      if (res.status === 200 || res.status === 403) return true;
    } catch {
      /* dinleyici henüz yok */
    }
    if (Date.now() > deadline) return false;
    await sleep(300);
  }
};

/** Windows'ta 48120'yi dinleyen yerel adres(ler): 0.0.0.0 mı 127.0.0.1 mi? */
const listeningAddrs = () => {
  try {
    const out = execSync('netstat -ano -p TCP', { encoding: 'utf8' });
    return out
      .split(/\r?\n/)
      .filter((l) => l.includes(`:${PORT}`) && /LISTENING/i.test(l))
      .map((l) => l.trim().split(/\s+/)[1])
      .filter(Boolean);
  } catch {
    return [];
  }
};

const waitForBind = async (expected, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const addrs = listeningAddrs();
    if (addrs.some((a) => a === `127.0.0.1:${PORT}` || a === `0.0.0.0:${PORT}`)) {
      if (addrs.some((a) => a.startsWith(expected))) return addrs;
    }
    if (Date.now() > deadline) return null;
    await sleep(300);
  }
};

const pickTauriPage = async (browser) => {
  for (const context of browser.contexts()) {
    for (const candidate of context.pages()) {
      const url = candidate.url();
      if (url.startsWith('devtools://') || url === 'about:blank') continue;
      const hasBridge = await candidate
        .evaluate(() => Boolean(window.__TAURI_INTERNALS__?.invoke))
        .catch(() => false);
      if (hasBridge) return candidate;
    }
  }
  return null;
};

const main = async () => {
  const browser = await waitForCdp(CDP);
  if (!browser) {
    console.error(`Uygulamaya bağlanılamadı (${CDP}).`);
    return endProbe(2);
  }
  const page = await pickTauriPage(browser);
  if (!page) {
    console.error('Tauri köprüsü olan uygulama penceresi bulunamadı.');
    return endProbe(2);
  }
  await page.waitForLoadState('load');
  await sleep(1200);

  const results = [];
  const report = (label, ok, detail) => {
    results.push({ label, ok, detail: detail ?? null });
    console.log(`${ok ? 'GEÇTİ' : 'KALDI'}  ${label}${detail ? ` — ${detail}` : ''}`);
  };

  const invoke = (cmd, args) =>
    page.evaluate(
      async ({ c, a }) => {
        try {
          return { ok: true, value: await window.__TAURI_INTERNALS__.invoke(c, a) };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
      { c: cmd, a: args },
    );

  const headers = (token) => (token ? { authorization: `Bearer ${token}` } : {});
  const downloadDir = await invoke('get_download_dir');
  if (!downloadDir.ok) {
    report('indirme klasörü okunabildi', false, String(downloadDir.error).slice(0, 120));
    return endProbe(1);
  }
  const downloadRoot = downloadDir.value;
  const phoneDir = join(downloadRoot, 'Telefon');

  const before = await invoke('phone_access_status');
  if (!before.ok) {
    report('telefon erişimi durumu okunabildi', false, String(before.error).slice(0, 120));
    return endProbe(1);
  }
  const originallyEnabled = Boolean(before.value?.enabled);
  const createdFiles = [];

  try {
    /* --- 1) Kapalıyken: eşleşme yok, köprü loopback'te ------------------ */
    await invoke('phone_access_set_enabled', { enabled: false });
    const boundOff = await waitForBind('127.0.0.1');
    report(
      'kapalıyken köprü yalnız 127.0.0.1 dinliyor',
      Boolean(boundOff) && boundOff.every((a) => a.startsWith('127.0.0.1') || a.startsWith('[::1]')),
      boundOff ? boundOff.join(', ') : 'dinleyici bulunamadı',
    );

    const pairOffInfo = await invoke('phone_access_pair_info');
    report(
      'kapalıyken QR bilgisi Türkçe hatayla reddedildi',
      !pairOffInfo.ok && /kapalı/i.test(String(pairOffInfo.error)),
      String(pairOffInfo.error ?? '').slice(0, 100),
    );

    const pairOff = await fetch(`${BRIDGE}/phone/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '12345678', deviceName: DEVICE_NAME }),
    });
    report('kapalıyken /phone/pair 403', pairOff.status === 403, `HTTP ${pairOff.status}`);

    /* --- 2) Aç: çalışma anında LAN dinleyicisi -------------------------- */
    const on = await invoke('phone_access_set_enabled', { enabled: true });
    const boundOn = await waitForBind('0.0.0.0');
    report(
      'açıkken köprü 0.0.0.0 dinliyor (yeniden başlatma yok)',
      Boolean(boundOn) && boundOn.some((a) => a.startsWith('0.0.0.0')),
      boundOn ? boundOn.join(', ') : 'dinleyici bulunamadı',
    );
    report(
      'durum yapısı {enabled, lanUrl, deviceCount}',
      on.ok && on.value?.enabled === true && 'deviceCount' in on.value,
      JSON.stringify(on.value ?? on.error).slice(0, 100),
    );

    await bridgeReady();

    /* --- 3) QR + tek kullanımlık kod ------------------------------------ */
    const info = await invoke('phone_access_pair_info');
    const infoValue = info.ok ? info.value : null;
    report(
      'QR bilgisi: url + 8 haneli kod + SVG',
      Boolean(
        infoValue &&
          /^http:\/\/\d+\.\d+\.\d+\.\d+:48120\/pair#\d{8}$/.test(infoValue.url) &&
          String(infoValue.qrSvg).startsWith('<svg') &&
          infoValue.expiresAt > Date.now() + 60_000,
      ),
      infoValue ? `${infoValue.url} · ${Math.round((infoValue.expiresAt - Date.now()) / 1000)} sn` : String(info.error),
    );

    const code = infoValue?.code;
    const pairRes = await fetch(`${BRIDGE}/phone/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, deviceName: DEVICE_NAME }),
    });
    const paired = pairRes.ok ? await pairRes.json() : null;
    report(
      'eşleşme cihaz token\'ı verdi',
      Boolean(paired?.token && paired?.deviceId && paired?.deviceName === DEVICE_NAME),
      `HTTP ${pairRes.status}`,
    );

    const reuse = await fetch(`${BRIDGE}/phone/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, deviceName: 'ikinci-cihaz' }),
    });
    report('eşleşme kodu tek kullanım', reuse.status === 401, `HTTP ${reuse.status}`);

    const token = paired.token;
    const deviceId = paired.deviceId;

    /* --- 4) Token kapsamı ---------------------------------------------- */
    const state = await fetch(`${BRIDGE}/phone/state`, { headers: headers(token) });
    const stateBody = state.ok ? await state.json() : null;
    report(
      '/phone/state cihaz token\'ıyla çalışıyor',
      state.status === 200 && stateBody?.enabled === true && stateBody?.deviceName === DEVICE_NAME,
      `HTTP ${state.status}`,
    );

    const pageRes = await fetch(`${BRIDGE}/`);
    const pageText = pageRes.ok ? await pageRes.text() : '';
    report(
      'telefon sayfası format listesini gönderiyor (YouTube → yt-dlp)',
      /function fillFormats\(list\)\s*\{[\s\S]{0,200}?formatList\s*=\s*list;/.test(pageText),
      `HTTP ${pageRes.status}`,
    );

    const bridgeToken = existsSync(join(APPDATA, 'bridge_token'))
      ? readFileSync(join(APPDATA, 'bridge_token'), 'utf8').trim()
      : '';
    const crossA = await fetch(`${BRIDGE}/phone/state`, { headers: headers(bridgeToken) });
    report('eklenti token\'ı /phone/* rotasında 401', crossA.status === 401, `HTTP ${crossA.status}`);

    const crossB = await fetch(`${BRIDGE}/formats?url=${encodeURIComponent('https://example.com')}`, {
      headers: headers(token),
    });
    report('cihaz token\'ı eklenti rotasında 401', crossB.status === 401, `HTTP ${crossB.status}`);

    /* --- 5) Dosya yüklemesi + ad çakışması ----------------------------- */
    const payload = randomBytes(3 * 1024 * 1024); // 2 MB gövde sınırının üstünde
    const baseName = `jv-verify-phone-${Date.now()}.bin`;
    const uploadOnce = async (bytes, name) => {
      const fd = new FormData();
      fd.append('file', new Blob([bytes], { type: 'application/octet-stream' }), name);
      const res = await fetch(`${BRIDGE}/phone/upload`, {
        method: 'POST',
        headers: headers(token),
        body: fd,
      });
      const body = res.ok ? await res.json() : null;
      return { status: res.status, body };
    };

    const up1 = await uploadOnce(payload, baseName);
    const file1 = Array.isArray(up1.body) ? up1.body[0] : null;
    const disk1 = file1 ? join(phoneDir, file1.filename) : '';
    if (disk1) createdFiles.push(disk1);
    report(
      'dosya akışla yüklendi (Telefon/ altında)',
      up1.status === 200 &&
        file1?.status === 'completed' &&
        Boolean(file1?.id) &&
        existsSync(disk1) &&
        sha(readFileSync(disk1)) === sha(payload),
      `${file1?.filename ?? '?'} · ${file1?.size ?? '?'} bayt`,
    );

    const up2 = await uploadOnce(payload, baseName);
    const file2 = Array.isArray(up2.body) ? up2.body[0] : null;
    const disk2 = file2 ? join(phoneDir, file2.filename) : '';
    if (disk2) createdFiles.push(disk2);
    report(
      'ad çakışmasında üzerine yazmıyor, (2) veriyor',
      up2.status === 200 &&
        file2?.filename !== file1?.filename &&
        /\s\(2\)\.bin$/.test(String(file2?.filename)) &&
        existsSync(disk2) &&
        sha(readFileSync(disk1)) === sha(payload) &&
        sha(readFileSync(disk2)) === sha(payload),
      `${file1?.filename} → ${file2?.filename}`,
    );

    /* --- 6) Transfer listesi + dosya indirme (Range) -------------------- */
    const listRes = await fetch(`${BRIDGE}/phone/transfers`, { headers: headers(token) });
    const transfers = listRes.ok ? await listRes.json() : [];
    const uploaded = transfers.find((t) => t.id === file1?.id);
    report(
      'yükleme transfer listesinde tamamlandı olarak görünüyor',
      Boolean(uploaded && uploaded.status === 'completed' && uploaded.fileId === file1.id && uploaded.progress === 100),
      uploaded ? `${uploaded.title} · %${uploaded.progress}` : 'kayıt yok',
    );

    const rangeRes = await fetch(`${BRIDGE}/phone/file/${encodeURIComponent(file1.id)}`, {
      headers: { ...headers(token), range: 'bytes=0-9' },
    });
    const rangeBody = rangeRes.status === 206 ? Buffer.from(await rangeRes.arrayBuffer()) : Buffer.alloc(0);
    report(
      'tamamlanan dosya Range ile indirilebiliyor',
      rangeRes.status === 206 &&
        rangeBody.length === 10 &&
        rangeBody.equals(payload.subarray(0, 10)) &&
        String(rangeRes.headers.get('content-range') ?? '').startsWith('bytes 0-9/'),
      `HTTP ${rangeRes.status} · ${rangeBody.length} bayt`,
    );

    const fullRes = await fetch(`${BRIDGE}/phone/file/${encodeURIComponent(file1.id)}`, {
      headers: headers(token),
    });
    const fullBody = Buffer.from(await fullRes.arrayBuffer());
    report(
      'tamamlanan dosya bütün olarak aynı',
      fullRes.status === 200 && sha(fullBody) === sha(payload),
      `${fullBody.length} bayt`,
    );

    /* --- 7) Düz dosya linki: yerel fixture (dış ağ yok) ----------------- */
    const fixture = randomBytes(512 * 1024);
    const server = createServer((req, res) => {
      const size = fixture.length;
      const head = {
        'content-type': 'application/octet-stream',
        'accept-ranges': 'bytes',
        'content-length': String(size),
      };
      if (req.method === 'HEAD') {
        res.writeHead(200, head);
        res.end();
        return;
      }
      const raw = req.headers.range;
      if (raw && /^bytes=\d*-\d*$/.test(raw)) {
        const [a, b] = raw.slice(6).split('-');
        const start = a === '' ? Math.max(0, size - Number(b)) : Number(a);
        const end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
        const part = fixture.subarray(start, end + 1);
        res.writeHead(206, {
          ...head,
          'content-length': String(part.length),
          'content-range': `bytes ${start}-${end}/${size}`,
        });
        res.end(part);
        return;
      }
      res.writeHead(200, head);
      res.end(fixture);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const fixtureUrl = `http://127.0.0.1:${server.address().port}/${`jv-verify-link-${Date.now()}.bin`}`;

    try {
      const formatsRes = await fetch(
        `${BRIDGE}/phone/formats?url=${encodeURIComponent(fixtureUrl)}`,
        { headers: headers(token) },
      );
      const formats = formatsRes.ok ? await formatsRes.json() : null;
      report(
        'düz dosya linkinde format listesi boş (format kavramı yok)',
        formatsRes.status === 200 && Array.isArray(formats) && formats.length === 0,
        `HTTP ${formatsRes.status}`,
      );

      const sendRes = await fetch(`${BRIDGE}/phone/url`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers(token) },
        body: JSON.stringify({ url: fixtureUrl }),
      });
      const sent = sendRes.ok ? await sendRes.json() : null;
      report('link kuyruğa alındı (jobId)', sendRes.status === 202 && Boolean(sent?.jobId), `HTTP ${sendRes.status}`);

      let downloaded = null;
      const deadline = Date.now() + 45_000;
      while (Date.now() < deadline) {
        const res = await fetch(`${BRIDGE}/phone/transfers`, { headers: headers(token) });
        const rows = res.ok ? await res.json() : [];
        const row = rows.find((t) => t.id === sent?.jobId);
        if (row && (row.status === 'completed' || row.status === 'error')) {
          downloaded = row;
          break;
        }
        await sleep(500);
      }
      report(
        'link indirmesi tamamlandı',
        downloaded?.status === 'completed',
        downloaded ? `${downloaded.status} · ${downloaded.title}` : 'zaman aşımı',
      );

      if (downloaded?.fileId) {
        const fileRes = await fetch(
          `${BRIDGE}/phone/file/${encodeURIComponent(downloaded.fileId)}`,
          { headers: headers(token) },
        );
        const body = Buffer.from(await fileRes.arrayBuffer());
        report(
          'inen fixture bayt bayt aynı',
          fileRes.status === 200 && sha(body) === sha(fixture),
          `${body.length} bayt`,
        );

        // Diskteki kopyayı da temizle (dosya adı probe'dan gelir).
        // Telefon kaynaklı link indirmeleri artık Telefon/ altına iner.
        for (const name of readdirSync(phoneDir)) {
          if (name.startsWith('jv-verify-link-')) createdFiles.push(join(phoneDir, name));
        }
        for (const name of readdirSync(downloadRoot)) {
          if (name.startsWith('jv-verify-link-')) createdFiles.push(join(downloadRoot, name));
        }
        report(
          'düz dosya linki Telefon/ altına indi',
          readdirSync(phoneDir).some((name) => name.startsWith('jv-verify-link-')),
          phoneDir,
        );
      }
    } finally {
      server.close();
    }

    /* --- 7b) HTML sayfası: dosya olarak kaydedilmez ------------------- */
    const pageHtml = Buffer.from('<!doctype html><html><title>JointVault test</title></html>');
    const pageServer = createServer((req, res) => {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': String(pageHtml.length),
      });
      res.end(req.method === 'HEAD' ? undefined : pageHtml);
    });
    await new Promise((resolve) => pageServer.listen(0, '127.0.0.1', resolve));
    const pageName = `jv-verify-page-${Date.now()}`;
    const pageUrl = `http://127.0.0.1:${pageServer.address().port}/${pageName}.html`;
    try {
      const htmlFormats = await fetch(
        `${BRIDGE}/phone/formats?url=${encodeURIComponent(pageUrl)}`,
        { headers: headers(token) },
      );
      const htmlList = htmlFormats.ok ? await htmlFormats.json() : null;
      report(
        'HTML sayfası düz dosya sayılmaz (format listesi boş değil)',
        htmlFormats.status !== 200 || (Array.isArray(htmlList) && htmlList.length > 0),
        `HTTP ${htmlFormats.status}`,
      );

      const htmlSend = await fetch(`${BRIDGE}/phone/url`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers(token) },
        body: JSON.stringify({ url: pageUrl }),
      });
      const htmlJob = htmlSend.ok ? await htmlSend.json() : null;
      report(
        'HTML linki yt-dlp yoluna alındı (turbo değil)',
        htmlSend.status === 202 && Boolean(htmlJob?.jobId),
        `HTTP ${htmlSend.status}`,
      );

      // İş biter (yt-dlp sayfayı çözemez → hata) ama HTML dosyası yazılmaz.
      const htmlDeadline = Date.now() + 30_000;
      while (Date.now() < htmlDeadline) {
        const res = await fetch(`${BRIDGE}/phone/transfers`, { headers: headers(token) });
        const rows = res.ok ? await res.json() : [];
        const row = rows.find((t) => t.id === htmlJob?.jobId);
        if (row && (row.status === 'completed' || row.status === 'error')) break;
        await sleep(500);
      }
      const htmlFiles = readdirSync(phoneDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.startsWith(pageName))
        .map((e) => e.name);
      for (const name of htmlFiles) createdFiles.push(join(phoneDir, name));
      report(
        'HTML yanıtı dosya olarak kaydedilmedi',
        htmlFiles.length === 0,
        htmlFiles.join(', ') || 'dosya yok',
      );
    } finally {
      pageServer.close();
    }

    /* --- 8) Cihaz iptali ----------------------------------------------- */
    const revoke = await invoke('phone_access_revoke', { deviceId });
    report('cihaz iptal edildi', revoke.ok, revoke.ok ? '' : String(revoke.error).slice(0, 100));

    const afterRevoke = await fetch(`${BRIDGE}/phone/state`, { headers: headers(token) });
    report('iptal sonrası eski token 401', afterRevoke.status === 401, `HTTP ${afterRevoke.status}`);

    const devices = await invoke('phone_access_devices');
    report(
      'cihaz listesinde iptal edilen cihaz yok',
      devices.ok && Array.isArray(devices.value) && !devices.value.some((d) => d.id === deviceId),
      devices.ok ? `${devices.value.length} cihaz` : String(devices.error).slice(0, 100),
    );
  } finally {
    // Test dosyalarını temizle.
    for (const file of createdFiles) {
      try {
        rmSync(file, { force: true });
      } catch {
        /* kilitli değilse gider */
      }
    }
    // Test kayıtlarını arşivden sil (yalnız bu sonda cihazının kaynak etiketi).
    await page
      .evaluate(async () => {
        try {
          await window.__TAURI_INTERNALS__.invoke('plugin:sql|execute', {
            db: 'sqlite:jointvault.db',
            query: "DELETE FROM downloads WHERE source = 'telefon:verify-phone'",
            values: [],
          });
          return true;
        } catch {
          return false;
        }
      })
      .catch(() => false);
    await invoke('phone_access_set_enabled', { enabled: originallyEnabled });
  }

  ensureOutDir();
  writeFileSync(
    join(OUT_DIR, 'phone-probe.json'),
    JSON.stringify(
      {
        kind: 'phone-access-probe',
        synthetic: false,
        capturedAt: new Date().toISOString(),
        note: 'Telefon erişimi: LAN dinleyicisi, eşleşme, token kapsamı, yükleme/çakışma, Range indirme, düz dosya linki, iptal.',
        results,
      },
      null,
      2,
    ),
    'utf8',
  );

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nSONUÇ: ${failed === 0 ? 'tüm kontroller GEÇTİ' : `${failed} kontrol KALDI`}`);
  return endProbe(failed === 0 ? 0 : 1);
};

await main();
