import WorkspaceIcon from '../WorkspaceIcon'

export default function AdminRefresh({ loading, onClick }: { loading: boolean; onClick(): void }) {
  const label = loading ? '加载中…' : '刷新'
  return <button type="button" className="admin-btn admin-refresh" title={label} aria-label={label}
    disabled={loading} onClick={onClick}>
    <WorkspaceIcon name="RefreshCw" /><span>{label}</span>
  </button>
}
