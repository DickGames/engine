import Phaser from 'phaser';

const WIDTH = 960;
const HEIGHT = 640;
const FRAME_W = 112;
const FRAME_H = 128;
const COLS = 8;
const ROWS = 4;
const FRAME_COUNT = COLS * ROWS;
const ATLAS_KEY = 'tide-atlas';

/**
 * Phaser 4.2.1 Canvas scene renderer for the tide comparison bench.
 * Caller owns the outer requestAnimationFrame; Phaser's loop is stopped.
 *
 * @param {HTMLElement} parent
 * @param {HTMLCanvasElement} atlas 8×4 sheet of 112×128 frames (ids 0..31)
 * @returns {Promise<{canvas: HTMLCanvasElement, draw: (list: Int32Array, count: number) => void}>}
 */
export async function renderer(parent, atlas) {
  /** @type {Phaser.Scene} */
  let scene;
  /** @type {Phaser.GameObjects.Image[]} */
  const images = [];

  const game = await new Promise((resolve, reject) => {
    let settled = false;
    new Phaser.Game({
      type: Phaser.CANVAS,
      width: WIDTH,
      height: HEIGHT,
      parent,
      transparent: true,
      pixelArt: true,
      antialias: false,
      roundPixels: true,
      clearBeforeRender: true,
      banner: false,
      autoFocus: false,
      audio: { noAudio: true },
      input: false,
      scale: {
        mode: Phaser.Scale.NONE,
        width: WIDTH,
        height: HEIGHT,
      },
      scene: {
        create() {
          try {
            scene = this;

            const texture = this.textures.addCanvas(ATLAS_KEY, atlas);
            for (let i = 0; i < FRAME_COUNT; i++) {
              const col = i % COLS;
              const row = (i / COLS) | 0;
              if (i >= 16 && i <= 18) texture.add(i, 0, col * FRAME_W + 48, row * FRAME_H + 76, 16, 16);
              else texture.add(i, 0, col * FRAME_W, row * FRAME_H, FRAME_W, FRAME_H);
            }
            texture.setFilter(Phaser.Textures.NEAREST);

            this.cameras.main.setRoundPixels(true);
            this.cameras.main.transparent = true;

            // Stop Phaser RAF; the bench drives frames via draw() → game.step().
            this.game.loop.stop();

            if (!settled) {
              settled = true;
              resolve(this.game);
            }
          } catch (err) {
            if (!settled) {
              settled = true;
              reject(err);
            }
          }
        },
      },
    });
  });

  // Game.start may start its loop after the scene create event.
  game.loop.stop();
  /**
   * @param {number} n
   */
  function ensurePool(n) {
    while (images.length < n) {
      const img = scene.add.image(0, 0, ATLAS_KEY, 0);
      img.setOrigin(0, 0);
      img.setVisible(false);
      images.push(img);
    }
  }

  /**
   * Synchronous one-shot render via Phaser Canvas + Image GameObjects.
   * @param {Int32Array} list packed triples: frameId, topLeftX, topLeftY
   * @param {number} count sprite count
   */
  function draw(list, count) {
    ensurePool(count);

    let o = 0;
    for (let i = 0; i < count; i++) {
      const frameId = list[o++];
      const x = list[o++];
      const y = list[o++];
      const img = images[i];
      if (img.frame.name !== frameId) img.setFrame(frameId, true, false);
      img.setPosition(x, y);
      if (!img.visible) img.setVisible(true);
    }

    for (let i = count; i < images.length; i++) {
      images[i].setVisible(false);
    }

    game.step(performance.now(), 0);
  }

  return { canvas: game.canvas, draw };
}
