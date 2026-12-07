import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { RefreshCw, Smartphone, TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SettingRow } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import { describeError } from '@/lib/errors';
import {
  PHONE_WARNING,
  formatCountdown,
  formatLastSeen,
  isPairExpired,
  qrDataUrl,
  type PhoneAccessStatus,
  type PhoneDevice,
  type PhonePairInfo,
} from '@/lib/phone-access';

export interface PhoneAccessSectionProps {
  status: PhoneAccessStatus | null;
  pair: PhonePairInfo | null;
  devices: PhoneDevice[];
  now: number;
  error: string | null;
  pairError: string | null;
  busy: boolean;
  pendingRevokeId: string | null;
  onToggle: (enabled: boolean) => void;
  onRefreshPair: () => void;
  onRequestRevoke: (id: string) => void;
  onCancelRevoke: () => void;
  onConfirmRevoke: (id: string) => void;
}

/*
 * Ayarlar → Telefon erişimi. Bölüm sunumdan ayrıldı: durumlar (kapalı, açık,
 * süresi dolmuş kod, boş/dolu cihaz listesi, iptal onayı) props ile çizilir ve
 * bileşen testleri gerçek işaretlemeyi buradan okur.
 */
export function PhoneAccessSection({
  status,
  pair,
  devices,
  now,
  error,
  pairError,
  busy,
  pendingRevokeId,
  onToggle,
  onRefreshPair,
  onRequestRevoke,
  onCancelRevoke,
  onConfirmRevoke,
}: PhoneAccessSectionProps) {
  const enabled = status?.enabled === true;
  const expired = pair ? isPairExpired(pair.expiresAt, now) : false;

  return (
    <div className="flex flex-col gap-6">
      <div className="settings-card flex flex-col divide-y divide-border/70 p-4">
        {status === null ? (
          <p className="py-2 text-sm text-muted-foreground" aria-busy="true">
            Yükleniyor…
          </p>
        ) : (
          <SettingRow
            label="Telefon erişimi"
            hint="Aynı ağdaki telefondan dosya gönderin ve PC'deki indirmeleri görün. Varsayılan kapalıdır."
            htmlFor="set-phone-access"
          >
            <Switch
              checked={enabled}
              disabled={busy}
              onCheckedChange={onToggle}
              aria-labelledby="set-phone-access"
            />
          </SettingRow>
        )}
        <p className="flex items-start gap-1.5 py-2 text-micro text-muted-foreground" role="note">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {PHONE_WARNING}
        </p>
        {error && (
          <p className="py-2 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>

      {enabled && (
        <>
          <section className="settings-card p-4" aria-labelledby="phone-pair-title">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 id="phone-pair-title" className="text-sm font-medium">
                Eşleşme
              </h3>
              {pair && (
                <span className="text-micro text-muted-foreground">
                  {expired ? (
                    'Süresi doldu'
                  ) : (
                    <>
                      Kalan süre <span data-num>{formatCountdown(pair.expiresAt, now)}</span>
                    </>
                  )}
                </span>
              )}
            </div>

            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
              <div className="flex size-36 shrink-0 items-center justify-center rounded-lg border border-border bg-white p-2">
                {pair ? (
                  <img
                    src={qrDataUrl(pair.qrSvg)}
                    alt="Eşleşme QR kodu"
                    width={144}
                    height={144}
                    className="size-full"
                  />
                ) : (
                  <span className="text-micro text-muted-foreground">QR yok</span>
                )}
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <div className="min-w-0">
                  <p className="text-micro text-muted-foreground">Telefondan bu adresi aç</p>
                  <p className="break-all text-micro" data-num>
                    {pair?.url ?? '—'}
                  </p>
                </div>
                <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
                  <div>
                    <p className="text-micro text-muted-foreground">Eşleşme kodu</p>
                    <p className="text-2xl font-semibold tracking-[0.16em]" data-num>
                      {pair?.code ?? '········'}
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={onRefreshPair} disabled={busy}>
                    <RefreshCw className="size-3.5" />
                    {expired ? 'Yeni kod' : 'Yenile'}
                  </Button>
                </div>
                {pairError ? (
                  <p className="text-micro text-destructive" role="alert">
                    {pairError}
                  </p>
                ) : expired ? (
                  <p className="text-micro text-muted-foreground" role="status">
                    Kodun süresi doldu. Yeni kod alın.
                  </p>
                ) : (
                  <p className="text-micro text-muted-foreground">
                    Kod 2 dakika geçerlidir ve bir kez kullanılır.
                  </p>
                )}
              </div>
            </div>
          </section>

          <section className="settings-card" aria-labelledby="phone-devices-title">
            <header className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3">
              <h3 id="phone-devices-title" className="text-sm font-medium">
                Cihazlar
              </h3>
              <Badge variant="secondary">{devices.length}</Badge>
            </header>
            {devices.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted-foreground">
                Henüz eşleşmiş cihaz yok. Telefonundan QR kodu okutunca burada görünür.
              </p>
            ) : (
              <ul className="divide-y divide-border/70">
                {devices.map((device) => (
                  <li
                    key={device.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Smartphone className="size-4" aria-hidden />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm font-medium">{device.name}</span>
                      <span className="text-micro text-muted-foreground">
                        Son görülme: <span data-num>{formatLastSeen(device.lastSeenAt, now)}</span>
                      </span>
                    </span>
                    {pendingRevokeId === device.id ? (
                      <span className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                        <span className="text-micro text-muted-foreground">
                          Erişim iptal edilsin mi?
                        </span>
                        <Button size="sm" variant="outline" onClick={onCancelRevoke}>
                          Vazgeç
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => onConfirmRevoke(device.id)}
                          disabled={busy}
                        >
                          İptal et
                        </Button>
                      </span>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onRequestRevoke(device.id)}
                        disabled={busy}
                      >
                        İptal
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export function PhoneAccessTab() {
  const [status, setStatus] = useState<PhoneAccessStatus | null>(null);
  const [pair, setPair] = useState<PhonePairInfo | null>(null);
  const [devices, setDevices] = useState<PhoneDevice[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingRevokeId, setPendingRevokeId] = useState<string | null>(null);

  const loadPairAndDevices = useCallback(async (): Promise<void> => {
    setPairError(null);
    try {
      const [nextPair, nextDevices] = await Promise.all([
        invoke<PhonePairInfo>('phone_access_pair_info'),
        invoke<PhoneDevice[]>('phone_access_devices'),
      ]);
      setPair(nextPair);
      setDevices(nextDevices);
      setNow(Date.now());
    } catch (e) {
      setPair(null);
      setPairError(describeError(e, 'Eşleşme bilgisi alınamadı.'));
    }
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const next = await invoke<PhoneAccessStatus>('phone_access_status');
        if (!live) return;
        setStatus(next);
        if (next.enabled) await loadPairAndDevices();
      } catch (e) {
        if (live) setError(describeError(e, 'Telefon erişimi durumu okunamadı.'));
      }
    })();
    return () => {
      live = false;
    };
  }, [loadPairAndDevices]);

  useEffect(() => {
    if (!status?.enabled) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [status?.enabled]);

  const handleToggle = async (enabled: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    setPendingRevokeId(null);
    try {
      const next = await invoke<PhoneAccessStatus>('phone_access_set_enabled', { enabled });
      setStatus(next);
      if (enabled) {
        await loadPairAndDevices();
      } else {
        setPair(null);
        setDevices([]);
        setPairError(null);
      }
    } catch (e) {
      setError(describeError(e, 'Telefon erişimi değiştirilemedi.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshPair = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    await loadPairAndDevices();
    setBusy(false);
  };

  const handleConfirmRevoke = async (id: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await invoke('phone_access_revoke', { deviceId: id });
      setDevices(await invoke<PhoneDevice[]>('phone_access_devices'));
      setPendingRevokeId(null);
    } catch (e) {
      setError(describeError(e, 'Cihaz iptal edilemedi.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PhoneAccessSection
      status={status}
      pair={pair}
      devices={devices}
      now={now}
      error={error}
      pairError={pairError}
      busy={busy}
      pendingRevokeId={pendingRevokeId}
      onToggle={(enabled) => void handleToggle(enabled)}
      onRefreshPair={() => void handleRefreshPair()}
      onRequestRevoke={setPendingRevokeId}
      onCancelRevoke={() => setPendingRevokeId(null)}
      onConfirmRevoke={(id) => void handleConfirmRevoke(id)}
    />
  );
}
