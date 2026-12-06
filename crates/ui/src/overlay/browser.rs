use super::*;
use js_sys::{Float32Array, Function, Uint32Array, Uint8Array};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct OverlaySurface(Context);
#[wasm_bindgen]
impl OverlaySurface {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self(Context::default())
    }
    pub fn font(&self, name: &str, bytes: Vec<u8>) {
        use egui::epaint::text::{FontInsert, FontPriority, InsertFontFamily};
        self.0.add_font(FontInsert::new(
            name,
            FontData::from_owned(bytes),
            vec![InsertFontFamily {
                family: FontFamily::Proportional,
                priority: FontPriority::Highest,
            }],
        ));
    }
    pub fn draw(
        &self,
        json: &str,
        scale: f32,
        texture: &Function,
        mesh: &Function,
    ) -> Result<String, JsValue> {
        #[derive(Deserialize)]
        struct Frame {
            safe: [f32; 4],
            dialog: Option<dialog::Dialog>,
            size: Option<[f32; 2]>,
            #[serde(flatten)]
            overlay: Overlay,
        }
        let frame: Frame =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let [l, t, r, b] = frame.safe;
        let safe = Rect::from_min_max(pos2(l, t), pos2(r, b));
        let bounds =
            Rect::from_min_size(Pos2::ZERO, Vec2::from(frame.size.unwrap_or([r + l, b + t])));
        let mut input = RawInput {
            screen_rect: Some(bounds),
            ..Default::default()
        };
        input
            .viewports
            .get_mut(&ViewportId::ROOT)
            .unwrap()
            .native_pixels_per_point = Some(scale);
        let mut hits = vec![];
        let out = self.0.run(input, |ctx| {
            hits = if let Some(d) = &frame.dialog {
                d.show(ctx, &frame.overlay.theme, bounds, safe)
            } else {
                frame.overlay.show(ctx, safe)
            }
        });
        for (_, delta) in out.textures_delta.set {
            let ImageData::Color(image) = delta.image;
            let bytes: Vec<u8> = image.pixels.iter().flat_map(|p| p.to_array()).collect();
            let [x, y] = delta.pos.unwrap_or_default();
            texture.call6(
                &JsValue::NULL,
                &(x as u32).into(),
                &(y as u32).into(),
                &(image.width() as u32).into(),
                &(image.height() as u32).into(),
                &delta.pos.is_none().into(),
                &Uint8Array::from(bytes.as_slice()),
            )?;
        }
        for prim in self.0.tessellate(out.shapes, out.pixels_per_point) {
            if let egui::epaint::Primitive::Mesh(m) = prim.primitive {
                let id = match m.texture_id {
                    TextureId::Managed(_) => 0,
                    TextureId::User(i) => i as u32 + 1,
                };
                let mut data = Vec::with_capacity(m.vertices.len() * 8);
                for v in m.vertices {
                    data.extend([v.pos.x, v.pos.y, v.uv.x, v.uv.y]);
                    data.extend(v.color.to_array().map(|x| x as f32 / 255.));
                }
                let clip = prim.clip_rect.intersect(bounds);
                mesh.call4(
                    &JsValue::NULL,
                    &id.into(),
                    &Float32Array::from(data.as_slice()),
                    &Uint32Array::from(m.indices.as_slice()),
                    &Float32Array::from(
                        [clip.left(), clip.top(), clip.right(), clip.bottom()].as_slice(),
                    ),
                )?;
            }
        }
        Ok(serde_json::to_string(&hits).unwrap())
    }
}
