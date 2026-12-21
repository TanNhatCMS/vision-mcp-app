import { useCallback, useEffect, useRef, useState } from 'react'
import { McpHttpClient, type AssetListItem } from '../lib/bridge'
import type { CropRelative, UploadImageArgs } from '../types/ui'

const TOKEN_KEY = 'vlm-token'

function defaultMcpUrl(): string {
  if (typeof window !== 'undefined' && window.location.protocol.startsWith('http')) return '/mcp'
  return 'http://127.0.0.1:18082/mcp'
}

export function useWorkspace(onError: (error: string | null) => void, onSelect: () => void) {
  const [url, setUrl] = useState(defaultMcpUrl)
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY) ?? '')
  const [client, setClient] = useState<McpHttpClient | null>(null)
  const [connected, setConnected] = useState<boolean | null>(null)
  const [connectError, setConnectError] = useState<string | null>(null)
  const [assets, setAssets] = useState<AssetListItem[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [imageLoading, setImageLoading] = useState(false)
  const initialConnection = useRef({ url, token })

  const loadAssets = useCallback(async (connection: McpHttpClient) => {
    const response = await connection.callTool('list_assets', { limit: 50 })
    const list = (response.structuredContent as { assets?: AssetListItem[] } | undefined)?.assets ?? []
    setAssets(list)
    return list
  }, [])

  const loadImage = useCallback(
    async (connection: McpHttpClient, assetId: string) => {
      setImageLoading(true)
      try {
        const resource = await connection.readResource(`asset://${assetId}`)
        setImageUrl(`data:${resource.mimeType};base64,${resource.blob}`)
      } catch (error) {
        onError(`không tải được ảnh ${assetId}: ${error instanceof Error ? error.message : String(error)}`)
        setImageUrl(null)
      } finally {
        setImageLoading(false)
      }
    },
    [onError],
  )

  const connect = useCallback(
    async (url: string, token: string) => {
      setConnected(null)
      setConnectError(null)
      const connection = new McpHttpClient(url, token || undefined)
      try {
        await connection.initialize()
        const tools = await connection.listTools()
        if (!tools.includes('vision_inspect')) {
          throw new Error(`server không có tool vision_inspect (tools: ${tools.join(', ')})`)
        }
        setClient(connection)
        setConnected(true)
        const [first] = await loadAssets(connection)
        if (first) {
          setActiveId(first.asset_id)
          await loadImage(connection, first.asset_id)
        }
      } catch (error) {
        setConnected(false)
        setConnectError(error instanceof Error ? error.message : String(error))
        setClient(null)
      }
    },
    [loadAssets, loadImage],
  )

  useEffect(() => {
    const { url, token } = initialConnection.current
    void connect(url, token)
  }, [connect])

  function reconnect() {
    localStorage.setItem(TOKEN_KEY, token)
    void connect(url, token)
  }

  const selectAsset = useCallback(
    async (assetId: string) => {
      if (!client) return
      setActiveId(assetId)
      onSelect()
      await loadImage(client, assetId)
    },
    [client, loadImage, onSelect],
  )

  async function refreshAssets() {
    if (client) await loadAssets(client)
  }

  const uploadAsset = useCallback(
    async (args: UploadImageArgs) => {
      if (!client) return false
      onError(null)
      const errorLabel = 'image_path' in args ? 'upload từ đường dẫn thất bại' : 'upload thất bại'
      try {
        const response = await client.callTool('upload_image', args)
        const asset = response.structuredContent as AssetListItem | undefined
        if (response.isError || !asset?.asset_id) throw new Error('upload_image không trả asset_id')
        await loadAssets(client)
        await selectAsset(asset.asset_id)
        return true
      } catch (error) {
        onError(`${errorLabel}: ${error instanceof Error ? error.message : String(error)}`)
        return false
      }
    },
    [client, loadAssets, onError, selectAsset],
  )

  async function createCrop(relative: CropRelative, onCreated: () => void) {
    if (!client || !activeId) return
    const response = await client.callTool('create_crop', { asset_id: activeId, relative })
    const crop = response.structuredContent as { asset_id?: string } | undefined
    if (response.isError || !crop?.asset_id) throw new Error('create_crop không trả asset_id')
    await loadAssets(client)
    onCreated()
    await selectAsset(crop.asset_id)
    return crop.asset_id
  }

  async function deleteActiveAsset(onDeleted: (id: string) => void) {
    if (!client || !activeId) return
    if (!window.confirm(`Xóa asset ${activeId}? Không khôi phục được.`)) return
    try {
      const response = await client.callTool('delete_asset', { asset_id: activeId })
      if (response.isError) throw new Error('delete_asset thất bại')
      const [first] = await loadAssets(client)
      onDeleted(activeId)
      if (first) await selectAsset(first.asset_id)
      else {
        setActiveId(null)
        setImageUrl(null)
      }
    } catch (error) {
      onError(`xóa asset thất bại: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    url,
    setUrl,
    token,
    setToken,
    client,
    connected,
    connectError,
    reconnect,
    assets,
    activeId,
    imageUrl,
    imageLoading,
    selectAsset,
    refreshAssets,
    uploadAsset,
    createCrop,
    deleteActiveAsset,
  }
}
