import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  clearCachedFiles,
  clearLocalChatData,
  estimateStorage,
  type StorageUsage,
} from '../../services/chat/db.js'
import { useChatStore } from '../../services/chat/store.js'
import { syncServer } from '../../services/relay.js'
import {
  backupsBytes,
  fetchServerStorage,
  STORAGE_RULE,
  type ServerStorage,
  type StorageFetchErrorCode,
} from '../../services/relayStorage.js'
import { showToast } from '../base/toastState.js'
import { SubPage } from './RelayPages.js'
import styles from './Settings.module.css'

const UNITS = ['B', 'KB', 'MB', 'GB']

const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 MB'
  }
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  // 小于 1MB 也按 MB 显示，避免出现「0.3 MB」这种模糊读数
  if (unit < 2) {
    value = bytes / 1024 / 1024
    unit = 2
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${UNITS[unit]}`
}

type ServerState =
  | { status: 'loading' }
  | { status: 'ok'; data: ServerStorage }
  | { status: 'error'; code: StorageFetchErrorCode }

const errorKeys: Record<StorageFetchErrorCode, TranslationKey> = {
  'no-server': 'storageServerOffline',
  unsupported: 'storageRuleUnsupported',
  version: 'storageRuleMismatch',
  http: 'storageRuleError',
  network: 'storageServerOffline',
}

/** 环形图：本地 / 服务器 / 缓存 占比 */
const Bar = ({ ratio, tone }: { ratio: number; tone: 'brand' | 'server' | 'cache' }) => (
  <div className={styles.storageBar}>
    <span
      className={`${styles.storageBarFill} ${styles[`storageBar_${tone}`]}`}
      style={{ width: `${Math.max(2, Math.min(100, ratio * 100))}%` }}
    />
  </div>
)

export const StoragePage = ({
  onBack,
  closing,
  zIndex,
}: {
  onBack: () => void
  closing?: boolean
  zIndex?: number
}) => {
  const t = useTranslate()
  const [usage, setUsage] = useState<StorageUsage | null>(null)
  const [server, setServer] = useState<ServerState>({ status: 'loading' })
  const [busy, setBusy] = useState<'cache' | 'local' | null>(null)
  const confirmRef = useRef<{ kind: 'cache' | 'local' | null; timer: number | null }>({
    kind: null,
    timer: null,
  })
  const [confirming, setConfirming] = useState<'cache' | 'local' | null>(null)

  const refresh = useCallback(async () => {
    const local = await estimateStorage()
    setUsage(local)
    try {
      const data = await fetchServerStorage(syncServer())
      setServer({ status: 'ok', data })
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? (error as { code: StorageFetchErrorCode }).code
          : 'network'
      setServer({ status: 'error', code: code ?? 'network' })
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const localBytes = usage ? usage.sessions + usage.localFiles : 0
  const cacheBytes = usage?.cachedFiles ?? 0
  const serverBytes = server.status === 'ok' ? server.data.totalLive : 0
  const total = localBytes + cacheBytes + serverBytes
  const max = Math.max(localBytes, serverBytes, cacheBytes, 1)
  const serverValue = (value: string): string =>
    server.status === 'loading' ? '…' : server.status === 'error' ? t(errorKeys[server.code]) : value

  /** 危险操作要连点两次：第一次变成「再点一次确认」，3 秒后自动复原 */
  const armConfirm = (kind: 'cache' | 'local') => {
    if (confirmRef.current.timer) {
      window.clearTimeout(confirmRef.current.timer)
    }
    confirmRef.current.kind = kind
    setConfirming(kind)
    confirmRef.current.timer = window.setTimeout(() => {
      confirmRef.current.kind = null
      setConfirming(null)
    }, 3000)
  }

  const clearCache = async () => {
    if (confirmRef.current.kind !== 'cache') {
      armConfirm('cache')
      return
    }
    setConfirming(null)
    confirmRef.current.kind = null
    if (cacheBytes === 0) {
      showToast({ key: 'storageCacheEmpty' })
      return
    }
    setBusy('cache')
    try {
      const result = await clearCachedFiles()
      await refresh()
      showToast({ key: 'storageClearCacheDone', params: { size: formatBytes(result.bytes) } })
    } finally {
      setBusy(null)
    }
  }

  const clearLocal = async () => {
    if (confirmRef.current.kind !== 'local') {
      armConfirm('local')
      return
    }
    setConfirming(null)
    confirmRef.current.kind = null
    setBusy('local')
    try {
      await clearLocalChatData()
      useChatStore.setState({ sessions: [], sessionCache: {}, activeId: null })
      await refresh()
      showToast({ key: 'storageClearLocalDone' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <SubPage title={t('settingsStorageUsage')} onBack={onBack} closing={closing} zIndex={zIndex}>
      <div className={styles.subPageList}>
        <div className={styles.storageOverview}>
          <div className={styles.storageDial}>
            <svg viewBox="0 0 100 100" aria-hidden>
              <circle cx="50" cy="50" r="42" className={styles.storageDialTrack} />
              <circle
                cx="50"
                cy="50"
                r="42"
                className={styles.storageDialServer}
                strokeDasharray={`${(serverBytes / Math.max(total, 1)) * 264} 264`}
                strokeDashoffset={-(localBytes / Math.max(total, 1)) * 264}
              />
              <circle
                cx="50"
                cy="50"
                r="42"
                className={styles.storageDialCache}
                strokeDasharray={`${(cacheBytes / Math.max(total, 1)) * 264} 264`}
                strokeDashoffset={-((localBytes + serverBytes) / Math.max(total, 1)) * 264}
              />
              <circle
                cx="50"
                cy="50"
                r="42"
                className={styles.storageDialLocal}
                strokeDasharray={`${(localBytes / Math.max(total, 1)) * 264} 264`}
              />
            </svg>
            <div className={styles.storageDialText}>
              <strong>{usage ? formatBytes(total) : '…'}</strong>
              <span>{t('storageTotal')}</span>
            </div>
          </div>
          <div className={styles.storageLegend}>
            <div className={styles.storageLegendRow}>
              <i className={styles.dotLocal} />
              <span>{t('storageLocal')}</span>
              <b>{usage ? formatBytes(localBytes) : '…'}</b>
            </div>
            <div className={styles.storageLegendRow}>
              <i className={styles.dotServer} />
              <span>{t('storageServer')}</span>
              <b>{serverValue(formatBytes(serverBytes))}</b>
            </div>
            <div className={styles.storageLegendRow}>
              <i className={styles.dotCache} />
              <span>{t('storageCache')}</span>
              <b>{usage ? formatBytes(cacheBytes) : '…'}</b>
            </div>
          </div>
        </div>

        <div className={styles.storageSection}>
          <div className={styles.storageHead}>
            <span>{t('storageChatData')}</span>
            <strong>{usage ? formatBytes(localBytes + cacheBytes + serverBytes) : t('storageCounting')}</strong>
          </div>
          <div className={styles.storageSub}>{t('storageChatDataHint')}</div>
        </div>

        {server.status === 'ok' && (
          <div className={styles.storageSection}>
            <div className={styles.storageHead}>
              <span>{t('storageServer')}</span>
              <strong>{formatBytes(server.data.totalLive)}</strong>
            </div>
            <div className={styles.storageSub}>
              {STORAGE_RULE}
              {' · '}
              {server.data.scope === 'global' ? t('storageScopeGlobal') : t('storageScopeSelf')}
            </div>

            <div className={styles.storageMetric}>
              <div className={styles.storageMetricHead}>
                <span>{t('storageChatPayload')}</span>
                <b>{formatBytes(server.data.chat.payloadBytes)}</b>
              </div>
              <Bar ratio={server.data.chat.payloadBytes / Math.max(server.data.totalLive, 1)} tone="server" />
              <div className={styles.storageSub}>
                {server.data.chat.sessions} · {t('storageDatabaseBytes')}{' '}
                {formatBytes(server.data.chat.databaseBytes)} · {t('storageTrash')}{' '}
                {server.data.chat.trashSessions}
              </div>
              <div className={styles.storageSub}>{t('storageChatPayloadHint')}</div>
            </div>

            <div className={styles.storageMetric}>
              <div className={styles.storageMetricHead}>
                <span>{t('storageAttachments')}</span>
                <b>{formatBytes(server.data.attachments.physicalBytes)}</b>
              </div>
              <Bar ratio={server.data.attachments.physicalBytes / Math.max(server.data.totalLive, 1)} tone="server" />
              <div className={styles.storageSub}>
                {server.data.attachments.physicalFiles} · {t('storageLogicalBytes')}{' '}
                {formatBytes(server.data.attachments.logicalBytes)}
              </div>
              <div className={styles.storageSub}>{t('storageAttachmentsHint')}</div>
            </div>

            <div className={styles.storageMetricHead}>
              <span>{t('storageTotalLive')}</span>
              <b>{formatBytes(server.data.totalLive)}</b>
            </div>
            <div className={styles.storageMetricHead}>
              <span>{t('storageBackups')}</span>
              <b>{formatBytes(backupsBytes(server.data))}</b>
            </div>
            <div className={styles.storageSub}>
              {server.data.backups.dbFiles} db · {server.data.backups.blobFiles} blobs · {t('storageBackupsHint')}
            </div>
            <div className={styles.storageMetricHead}>
              <span>{t('storageTotalWithBackups')}</span>
              <b>{formatBytes(server.data.totalWithBackups)}</b>
            </div>
            {server.data.tmp.bytes > 0 && (
              <div className={styles.storageSub}>
                {t('storageTmp')} {formatBytes(server.data.tmp.bytes)}
              </div>
            )}
          </div>
        )}

        <div className={styles.storageSection}>
          <div className={styles.storageHead}>
            <span>{t('storageLocal')}</span>
            <strong>{usage ? formatBytes(localBytes) : '…'}</strong>
          </div>
          <Bar ratio={localBytes / max} tone="brand" />
          <div className={styles.storageSub}>{usage ? `${usage.sessionCount} 个会话` : ''}</div>
        </div>

        <div className={styles.storageSection}>
          <div className={styles.storageHead}>
            <span>{t('storageCache')}</span>
            <strong>{usage ? formatBytes(cacheBytes) : '…'}</strong>
          </div>
          <Bar ratio={cacheBytes / max} tone="cache" />
          <div className={styles.storageSub}>{t('storageClearCacheHint')}</div>
          <button
            type="button"
            className={styles.storageAction}
            disabled={busy !== null}
            onClick={() => void clearCache()}
          >
            {confirming === 'cache' ? t('storageConfirm') : t('storageClearCache')}
            <span>{t('storageRun')}</span>
          </button>
        </div>

        <div className={styles.storageSection}>
          <div className={styles.storageHead}>
            <span>{t('storageClearLocal')}</span>
            <strong>{usage ? formatBytes(localBytes) : '…'}</strong>
          </div>
          <div className={styles.storageSub}>{t('storageClearLocalHint')}</div>
          <button
            type="button"
            className={`${styles.storageAction} ${styles.storageActionDanger}`}
            disabled={busy !== null}
            onClick={() => void clearLocal()}
          >
            {confirming === 'local' ? t('storageConfirm') : t('storageClearLocal')}
            <span>{t('storageRun')}</span>
          </button>
        </div>
      </div>
    </SubPage>
  )
}
