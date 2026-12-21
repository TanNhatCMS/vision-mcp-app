import path from 'node:path'

export const VISION_APP_RESOURCE_URI = 'ui://aot-vision/vision-workbench.html'

export function getVisionAppHtmlPath(): string {
  const uiDir = path.resolve(
    (process.env.VISION_UI_DIR ?? '').trim() || path.join(process.cwd(), 'apps', 'vision-ui', 'dist'),
  )
  return path.join(uiDir, 'index.html')
}
