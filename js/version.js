/* Web 环境版本回退；原生外壳会在 documentStart 注入实际程序版本。 */
if (!window.__AURORA_APP_VERSION__) {
  window.__AURORA_APP_VERSION__ = '1.4.0-pre';
}
