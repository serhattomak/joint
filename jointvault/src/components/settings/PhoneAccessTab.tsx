import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Check,
  CheckCircle2,
  Copy,
  Pencil,
  QrCode,
  RefreshCw,
  Smartphone,
  TriangleAlert,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SettingRow } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import { writeClipboardText } from '@/lib/clipboard';
import { describeError } from '@/lib/errors';
import {
  PHONE_WARNING,
  formatCountdown,
  formatLastSeen,
  pairExpiresAt,
  pairPhase,
  pairedDeviceFor,
  phonePairAddresses,
  qrDataUrl,
  type PhoneAccessStatus,
  type PhoneDevice,
  type PhonePairAddress,
  type PhonePairInfo,
  type PhonePairStatus,
} from '@/lib/phone-access';

const PAIR_POLL_MS = 2500;

const GUIDE_STEPS = [
  'Telefon erişimini aç; aynı Wi-Fi ağındaki telefon bu bilgisayara bağlanır.',
  'QR kodu telefonun kamerasıyla okut ya da ekrandaki adresi açıp 8 haneli kodu gir.',
  'Telefondan dosya gönder; indirmeler doğrudan PC’ye düşer.',
];

export interface PhoneAccessSectionProps {
  status: PhoneAccessStatus | null;
  pair: PhonePairInfo | null;
  pairStatus: PhonePairStatus | null;
  devices: PhoneDevice[];
  now: number;
  error: string | null;
  pairError: string | null;
  busy: boolean;
  pendingRevokeId: string | null;
  editingDeviceId: string | null;
  editName: string;
  renameError: string | null;
  copiedAddress: 'primary' | 'secondary' | null;
  onToggle: (enabled: boolean) => void;
  onRefreshPair: () => void;
  onRequestRevoke: (id: string) => void;
  onCancelRevoke: () => void;
  onConfirmRevoke: (id: string) => void;
  onStartRename: (device: PhoneDevice) => void;
  onEditNameChange: (name: string) => void;
  onSaveRename: () => void;
  onCancelRename: () => void;
  onCopyAddress: (slot: 'primary' | 'secondary', url: string) => void;
}

function PairAddressRow({
  address,
  slot,
  copied,
  onCopy,
}: {
  address: PhonePairAddress;
  slot: 'primary' | 'secondary';
  copied: boolean;
  onCopy: (slot: 'primary' | 'secondary', url: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <p className="text-micro text-muted-foreground">{address.label}</p>
        <p className="break-all text-micro" data-num>
          {address.url}
        </p>
      </div>
      <Button
        variant="outline"
        size="xs"
        className="shrink-0"
        aria-label={address.kind === 'mdns' ? 'mDNS adresini kopyala' : 'IP adresini kopyala'}
        onClick={() => onCopy(slot, address.url)}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? 'Kopyalandı' : 'Kopyala'}
      </Button>
    </div>
  );
}

/*
 * Ayarlar → Telefon erişimi. Bölüm sunumdan ayrıldı: durumlar (kapalı, açık,
 * süresi dolmuş kod, boş/dolu cihaz listesi, iptal onayı, satır içi yeniden
 * adlandırma) props ile çizilir ve bileşen testleri gerçek işaretlemeyi buradan
 * okur.
 */
export function PhoneAccessSection({
  status,
  pair,
  pairStatus,
  devices,
  now,
  error,
  pairError,
  busy,
  pendingRevokeId,
  editingDeviceId,
  editName,
  renameError,
  copiedAddress,
  onToggle,
  onRefreshPair,
  onRequestRevoke,
  onCancelRevoke,
  onConfirmRevoke,
  onStartRename,
  onEditNameChange,
  onSaveRename,
  onCancelRename,
  onCopyAddress,
}: PhoneAccessSectionProps) {
  const enabled = status?.enabled === true;
  const phase = pairPhase(pair, pairStatus, now);
  const expiresAt = pairExpiresAt(pair, pairStatus);
  const addresses = phonePairAddresses(status, pair);
  const pairedBase = pairedDeviceFor(pair, pairStatus);
  const paired = pairedBase
    ? (devices.find((device) => device.id === pairedBase.id) ?? pairedBase)
    : null;
  const hasMdnsAddress =
    addresses?.primary.kind === 'mdns' || addresses?.secondary?.kind === 'mdns';

  const countdown =
    phase === 'active' && expiresAt !== null ? formatCountdown(expiresAt, now) : null;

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
        {status && !enabled && (
          <div className="py-2">
            <h3 className="text-sm font-medium">Telefon erişimi nedir?</h3>
            <ol className="mt-2 flex flex-col gap-2">
              {GUIDE_STEPS.map((step, index) => (
                <li key={step} className="flex items-start gap-2.5">
                  <span
                    className="mt-px flex size-5 shrink-0 items-center justify-center rounded-xs bg-muted font-mono text-2xs text-muted-foreground"
                    data-num
                  >
                    {index + 1}
                  </span>
                  <span className="text-micro text-muted-foreground">{step}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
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
                  {countdown ? (
                    <>
                      Kalan süre <span data-num>{countdown}</span>
                    </>
                  ) : phase === 'paired' ? (
                    'Eşleşme tamamlandı'
                  ) : phase === 'expired' ? (
                    'Süresi doldu'
                  ) : phase === 'invalid' ? (
                    'Kod geçersiz'
                  ) : null}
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
                    className={phase === 'active' ? 'size-full' : 'size-full opacity-40'}
                  />
                ) : (
                  <span className="text-micro text-muted-foreground">QR yok</span>
                )}
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-3">
                {phase === 'active' && (
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    <QrCode className="size-4 text-primary" aria-hidden />
                    QR’ı telefonla okut
                  </p>
                )}
                {phase === 'paired' && paired && (
                  <p className="flex items-center gap-1.5 text-sm font-medium" role="status">
                    <CheckCircle2 className="size-4 text-primary" aria-hidden />
                    Eşleşti: {paired.name}
                  </p>
                )}
                {phase === 'expired' && (
                  <p className="flex items-center gap-1.5 text-sm font-medium" role="status">
                    <TriangleAlert className="size-4 text-muted-foreground" aria-hidden />
                    Kodun süresi doldu. Yeni kod alın.
                  </p>
                )}
                {phase === 'invalid' && (
                  <p className="flex items-center gap-1.5 text-sm font-medium" role="status">
                    <TriangleAlert className="size-4 text-muted-foreground" aria-hidden />
                    Kod artık geçerli değil. Yeni kod alın.
                  </p>
                )}

                {addresses && (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <p className="text-micro text-muted-foreground">Telefondan bu adresi aç</p>
                    <div className="flex flex-col divide-y divide-border/70">
                      <PairAddressRow
                        address={addresses.primary}
                        slot="primary"
                        copied={copiedAddress === 'primary'}
                        onCopy={onCopyAddress}
                      />
                      {addresses.secondary && (
                        <PairAddressRow
                          address={addresses.secondary}
                          slot="secondary"
                          copied={copiedAddress === 'secondary'}
                          onCopy={onCopyAddress}
                        />
                      )}
                    </div>
                    {addresses.mdnsError && (
                      <p
                        className="flex items-start gap-1.5 text-micro text-muted-foreground"
                        role="note"
                      >
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                        mDNS yayını kurulamadı: {addresses.mdnsError} IP adresini kullanın.
                      </p>
                    )}
                    {hasMdnsAddress && (
                      <p className="text-micro text-muted-foreground">
                        Android’de .local çözülmezse IP adresini kullanın.
                      </p>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
                  <div>
                    <p className="text-micro text-muted-foreground">Eşleşme kodu</p>
                    <p
                      className={
                        phase === 'expired' || phase === 'invalid'
                          ? 'text-2xl font-semibold tracking-[0.16em] text-muted-foreground'
                          : 'text-2xl font-semibold tracking-[0.16em]'
                      }
                      data-num
                    >
                      {pair?.code ?? '········'}
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={onRefreshPair} disabled={busy}>
                    <RefreshCw className="size-3.5" />
                    {phase === 'active' ? 'Yenile' : 'Yeni kod'}
                  </Button>
                </div>
                {pairError ? (
                  <p className="text-micro text-destructive" role="alert">
                    {pairError}
                  </p>
                ) : phase === 'expired' ? (
                  <p className="text-micro text-muted-foreground" role="status">
                    Kodun süresi doldu. Yeni kod alın.
                  </p>
                ) : phase === 'invalid' ? (
                  <p className="text-micro text-muted-foreground" role="status">
                    Kod artık geçerli değil. Yeni kod alın.
                  </p>
                ) : phase === 'paired' ? (
                  <p className="text-micro text-muted-foreground">
                    Yeni bir telefon eşleştirmek için yeni kod alın.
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
                    {editingDeviceId === device.id ? (
                      <form
                        className="flex min-w-0 flex-1 flex-col gap-1"
                        onSubmit={(event) => {
                          event.preventDefault();
                          onSaveRename();
                        }}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <Input
                            autoFocus
                            aria-label="Cihaz adı"
                            value={editName}
                            maxLength={60}
                            disabled={busy}
                            onChange={(event) => onEditNameChange(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Escape') {
                                event.preventDefault();
                                onCancelRename();
                              }
                            }}
                            className="h-7 max-w-56"
                          />
                          <Button
                            type="submit"
                            size="sm"
                            disabled={busy || !editName.trim()}
                          >
                            Kaydet
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={onCancelRename}
                            disabled={busy}
                          >
                            Vazgeç
                          </Button>
                        </div>
                        <span className="text-micro text-muted-foreground">
                          Son görülme:{' '}
                          <span data-num>{formatLastSeen(device.lastSeenAt, now)}</span>
                        </span>
                        {renameError && (
                          <p className="text-micro text-destructive" role="alert">
                            {renameError}
                          </p>
                        )}
                      </form>
                    ) : (
                      <>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm font-medium">{device.name}</span>
                          <span className="text-micro text-muted-foreground">
                            Son görülme:{' '}
                            <span data-num>{formatLastSeen(device.lastSeenAt, now)}</span>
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
                          <span className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => onStartRename(device)}
                              disabled={busy}
                            >
                              <Pencil className="size-3.5" />
                              Yeniden adlandır
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => onRequestRevoke(device.id)}
                              disabled={busy}
                            >
                              İptal
                            </Button>
                          </span>
                        )}
                      </>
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
  const [pairStatus, setPairStatus] = useState<PhonePairStatus | null>(null);
  const [devices, setDevices] = useState<PhoneDevice[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingRevokeId, setPendingRevokeId] = useState<string | null>(null);
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [copiedAddress, setCopiedAddress] = useState<'primary' | 'secondary' | null>(null);

  const pairRef = useRef<PhonePairInfo | null>(null);
  const autoPairedPairRef = useRef<string | null>(null);

  useEffect(() => {
    pairRef.current = pair;
  }, [pair]);

  const loadPanel = useCallback(async (): Promise<void> => {
    setPairError(null);
    try {
      // pair_info mDNS yayınını da tazeler; durum/cihazlar ondan sonra okunur.
      const nextPair = await invoke<PhonePairInfo>('phone_access_pair_info');
      const [nextDevices, nextPairStatus] = await Promise.all([
        invoke<PhoneDevice[]>('phone_access_devices'),
        invoke<PhonePairStatus>('phone_access_pair_status'),
      ]);
      setPair(nextPair);
      setDevices(nextDevices);
      setPairStatus(nextPairStatus);
      setNow(Date.now());
    } catch (e) {
      setPair(null);
      setPairStatus(null);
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
        if (next.enabled) await loadPanel();
      } catch (e) {
        if (live) setError(describeError(e, 'Telefon erişimi durumu okunamadı.'));
      }
    })();
    return () => {
      live = false;
    };
  }, [loadPanel]);

  useEffect(() => {
    if (!status?.enabled) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [status?.enabled]);

  const phase = pairPhase(pair, pairStatus, now);

  /*
   * Canlı eşleşme: kod tüketilince "Eşleşti" hemen görünür ve cihaz listesi
   * kendiliğinden tazelenir. Yoklama sekme gizlenince durur, görününce hemen
   * bir tur atar; böylece arka planda boşuna çalışmaz.
   */
  useEffect(() => {
    if (!status?.enabled) return;
    let timer: number | null = null;
    let stopped = false;

    const tick = async (): Promise<void> => {
      if (stopped) return;
      try {
        const next = await invoke<PhonePairStatus>('phone_access_pair_status');
        if (stopped) return;
        setPairStatus(next);
        setNow(Date.now());
        const currentPair = pairRef.current;
        if (!currentPair) return;
        if (
          next.codeActive &&
          next.expiresAt &&
          Math.abs(next.expiresAt - currentPair.expiresAt) > 1000
        ) {
          await loadPanel();
          return;
        }
        const paired = pairedDeviceFor(currentPair, next);
        if (paired) {
          setDevices((prev) =>
            prev.some((device) => device.id === paired.id) ? prev : [paired, ...prev],
          );
        }
      } catch {
        /* yoklama sessiz kalır; sonraki tur yeniden dener */
      }
    };
    const start = (): void => {
      if (timer !== null) return;
      void tick();
      timer = window.setInterval(() => void tick(), PAIR_POLL_MS);
    };
    const stop = (): void => {
      if (timer === null) return;
      window.clearInterval(timer);
      timer = null;
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') start();
      else stop();
    };
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [status?.enabled, loadPanel]);

  // Eşleşme bir kez tamamlanınca cihaz listesini sunucudan tazele.
  const pairedKey =
    phase === 'paired' && pair
      ? `${pair.expiresAt}:${pairStatus?.lastPairedDevice?.id ?? ''}`
      : null;
  useEffect(() => {
    if (!pairedKey || autoPairedPairRef.current === pairedKey) return;
    autoPairedPairRef.current = pairedKey;
    void invoke<PhoneDevice[]>('phone_access_devices')
      .then((list) => setDevices(list))
      .catch(() => {
        /* eşleşen cihaz zaten listede; sunucu turu bir sonraki yoklamada dener */
      });
  }, [pairedKey]);

  const handleToggle = async (enabled: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    setPendingRevokeId(null);
    setEditingDeviceId(null);
    setRenameError(null);
    try {
      const next = await invoke<PhoneAccessStatus>('phone_access_set_enabled', { enabled });
      setStatus(next);
      if (enabled) {
        await loadPanel();
      } else {
        setPair(null);
        setPairStatus(null);
        setDevices([]);
        setPairError(null);
        setCopiedAddress(null);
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
    await loadPanel();
    setBusy(false);
  };

  const handleConfirmRevoke = async (id: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await invoke('phone_access_revoke', { deviceId: id });
      setDevices(await invoke<PhoneDevice[]>('phone_access_devices'));
      setPendingRevokeId(null);
      if (editingDeviceId === id) setEditingDeviceId(null);
    } catch (e) {
      setError(describeError(e, 'Cihaz iptal edilemedi.'));
    } finally {
      setBusy(false);
    }
  };

  const handleStartRename = (device: PhoneDevice): void => {
    setEditingDeviceId(device.id);
    setEditName(device.name);
    setRenameError(null);
    setPendingRevokeId(null);
  };

  const handleCancelRename = (): void => {
    setEditingDeviceId(null);
    setRenameError(null);
  };

  const handleSaveRename = async (): Promise<void> => {
    if (!editingDeviceId) return;
    setBusy(true);
    setRenameError(null);
    try {
      const updated = await invoke<PhoneDevice>('phone_access_rename_device', {
        deviceId: editingDeviceId,
        name: editName,
      });
      setDevices((prev) =>
        prev.map((device) => (device.id === updated.id ? updated : device)),
      );
      setEditingDeviceId(null);
    } catch (e) {
      setRenameError(describeError(e, 'Cihaz adı değiştirilemedi.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyAddress = async (
    slot: 'primary' | 'secondary',
    url: string,
  ): Promise<void> => {
    setPairError(null);
    const result = await writeClipboardText(url);
    if (!result.ok) {
      setPairError(result.error);
      return;
    }
    setCopiedAddress(slot);
    window.setTimeout(() => {
      setCopiedAddress((prev) => (prev === slot ? null : prev));
    }, 1600);
  };

  return (
    <PhoneAccessSection
      status={status}
      pair={pair}
      pairStatus={pairStatus}
      devices={devices}
      now={now}
      error={error}
      pairError={pairError}
      busy={busy}
      pendingRevokeId={pendingRevokeId}
      editingDeviceId={editingDeviceId}
      editName={editName}
      renameError={renameError}
      copiedAddress={copiedAddress}
      onToggle={(enabled) => void handleToggle(enabled)}
      onRefreshPair={() => void handleRefreshPair()}
      onRequestRevoke={setPendingRevokeId}
      onCancelRevoke={() => setPendingRevokeId(null)}
      onConfirmRevoke={(id) => void handleConfirmRevoke(id)}
      onStartRename={handleStartRename}
      onEditNameChange={setEditName}
      onSaveRename={() => void handleSaveRename()}
      onCancelRename={handleCancelRename}
      onCopyAddress={(slot, url) => void handleCopyAddress(slot, url)}
    />
  );
}
