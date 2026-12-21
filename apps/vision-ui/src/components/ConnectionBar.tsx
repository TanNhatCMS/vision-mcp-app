import logoMark from '../aot-vision-mark.svg'
import logoMarkWhite from '../aot-vision-mark-white.svg'
import type { ConnectionBarProps } from '../types/ui'

export function ConnectionBar({
  url,
  token,
  connected,
  error,
  onUrlChange,
  onTokenChange,
  onConnect,
}: ConnectionBarProps) {
  return (
    <>
      <header>
        <div className="brand-lockup">
          <picture>
            <source media="(prefers-color-scheme: dark)" srcSet={logoMarkWhite} />
            <img src={logoMark} alt="AOT Vision" className="brand-mark" />
          </picture>
        </div>
        <span className={`conn ${connected === true ? 'ok' : connected === false ? 'bad' : ''}`}>
          {connected === true
            ? '● đã nối MCP server'
            : connected === false
              ? '● chưa nối được'
              : '● đang nối…'}
        </span>
      </header>
      <section className="server-row">
        <label>
          MCP server
          <input
            value={url}
            onChange={(event) => onUrlChange(event.target.value)}
            placeholder="http://127.0.0.1:18082/mcp"
          />
        </label>
        <label>
          Token (nếu có)
          <input
            value={token}
            onChange={(event) => onTokenChange(event.target.value)}
            placeholder="MCP_HTTP_TOKEN"
            type="password"
          />
        </label>
        <button onClick={onConnect}>Kết nối</button>
        {error && <span className="error-inline">{error}</span>}
      </section>
    </>
  )
}
