/**
 * 漫畫式衝擊閃光。
 *
 * 電擊命中的那一瞬間，整張畫面會「負片化」一下：
 *   - 一層純白的 DOM 覆蓋層，用 mix-blend-mode: difference，
 *     白色 difference 等於把底下所有顏色反相 → 黑變白、白變黑。
 *   - 用 steps() 的硬切分，讓閃光不是柔順的淡入淡出，而是像漫畫分鏡
 *     一格一格地跳。
 *   - 同時把 canvas 的對比拉高、彩度壓掉，做出網點印刷的錯覺。
 *
 * 這是用 CSS + Web Animations API 做的，不佔用 WebGL 的後處理管線。
 */
export class ImpactFlash {
  constructor({ onShake } = {}) {
    this.el = document.getElementById('impact');
    this.canvas = document.getElementById('scene');
    this.onShake = onShake;
  }

  /**
   * @param {number} strength 0~1.5，越大閃得越狠
   */
  trigger(strength = 1) {
    this.onShake?.(strength);

    if (this.el) {
      this.el.animate(
        [
          { opacity: 0, offset: 0 },
          { opacity: 1, offset: 0.05 },
          { opacity: 0.06, offset: 0.30 },
          { opacity: 0.92, offset: 0.44 },
          { opacity: 0.10, offset: 0.62 },
          { opacity: 0.55, offset: 0.74 },
          { opacity: 0, offset: 1 },
        ],
        {
          duration: 300,
          easing: 'steps(4, end)',
          fill: 'none',
        }
      );
    }

    // 對比／彩度的抽格：跟負片交錯，會產生「印刷網點」的錯覺
    this.canvas?.animate(
      [
        { filter: 'contrast(1) saturate(1) brightness(1)' },
        { filter: 'contrast(2.2) saturate(0.05) brightness(1.35)' },
        { filter: 'contrast(1.35) saturate(0.5) brightness(0.95)' },
        { filter: 'contrast(1) saturate(1) brightness(1)' },
      ],
      {
        duration: 280,
        easing: 'steps(4, end)',
        fill: 'none',
      }
    );
  }
}
