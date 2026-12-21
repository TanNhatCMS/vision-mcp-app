import type { AssetStripProps } from '../types/ui'

export function AssetStrip({ assets, activeId, connected, onSelect, onRefresh }: AssetStripProps) {
  if (!assets.length) return null

  return (
    <section className="asset-strip">
      {assets.map((asset) => (
        <button
          key={asset.asset_id}
          className={asset.asset_id === activeId ? 'active' : ''}
          onClick={() => onSelect(asset.asset_id)}
          title={`${asset.asset_id} · ${asset.width}x${asset.height} · ${asset.mime_type}`}
        >
          {asset.asset_id}
          <small>
            {asset.width}x{asset.height}
            {asset.parent_asset_id ? ' · crop' : ''}
          </small>
        </button>
      ))}
      <button className="refresh" onClick={onRefresh} disabled={!connected}>
        ↻ Làm mới
      </button>
    </section>
  )
}
