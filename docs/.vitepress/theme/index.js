import DefaultTheme from 'vitepress/theme'
import './custom.css'
import PipelineFlow from './components/PipelineFlow.vue'
import PlatformCards from './components/PlatformCards.vue'
import ReleaseCta from './components/ReleaseCta.vue'
import StatsBand from './components/StatsBand.vue'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('PipelineFlow', PipelineFlow)
    app.component('PlatformCards', PlatformCards)
    app.component('ReleaseCta', ReleaseCta)
    app.component('StatsBand', StatsBand)
  }
}