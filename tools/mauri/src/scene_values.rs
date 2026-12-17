//! Deterministic JSON Schema subset for component/resource values (scene3 + author3).

use anyhow::{bail, ensure, Result};
use serde_json::{Map, Value};

const ALLOWED: &[&str] = &[
    "additionalProperties",
    "const",
    "enum",
    "items",
    "maxItems",
    "maximum",
    "maxLength",
    "minItems",
    "minimum",
    "minLength",
    "properties",
    "required",
    "type",
];

/// Validate `value` against a JSON Schema subset used by project component/resource maps.
pub fn validate(schema: &Value, value: &Value, label: &str) -> Result<()> {
    check_schema(schema, label)?;
    match schema {
        Value::Bool(true) => Ok(()),
        Value::Bool(false) => bail!("{label}: value not allowed"),
        Value::Object(map) => apply(map, value, label),
        _ => bail!("{label}: schema must be a boolean or object"),
    }
}

fn check_schema(schema: &Value, label: &str) -> Result<()> {
    match schema {
        Value::Bool(_) => Ok(()),
        Value::Object(map) => {
            for key in map.keys() {
                ensure!(
                    ALLOWED.contains(&key.as_str()),
                    "{label}: unsupported schema keyword {key}"
                );
            }
            if let Some(v) = map.get("type") {
                type_spec(v, label)?;
            }
            if let Some(v) = map.get("enum") {
                v.as_array()
                    .filter(|a| !a.is_empty())
                    .ok_or_else(|| anyhow::anyhow!("{label}: enum must be a non-empty array"))?;
            }
            for name in ["minimum", "maximum"] {
                if let Some(v) = map.get(name) {
                    ensure!(v.is_number(), "{label}: {name} must be a number");
                }
            }
            for name in ["minItems", "maxItems", "minLength", "maxLength"] {
                if let Some(v) = map.get(name) {
                    ensure!(
                        v.as_u64().is_some(),
                        "{label}: {name} must be a non-negative integer"
                    );
                }
            }
            if let Some(v) = map.get("required") {
                let req = v.as_array().ok_or_else(|| {
                    anyhow::anyhow!("{label}: required must be an array of strings")
                })?;
                for item in req {
                    ensure!(
                        item.as_str().is_some(),
                        "{label}: required must be an array of strings"
                    );
                }
            }
            if let Some(v) = map.get("properties") {
                let props = v
                    .as_object()
                    .ok_or_else(|| anyhow::anyhow!("{label}: properties must be an object"))?;
                for (key, sub) in props {
                    check_schema(sub, &format!("{label}.properties.{key}"))?;
                }
            }
            if let Some(v) = map.get("items") {
                check_schema(v, &format!("{label}.items"))?;
            }
            if let Some(v) = map.get("additionalProperties") {
                ensure!(
                    v.is_boolean(),
                    "{label}: additionalProperties must be a boolean"
                );
            }
            Ok(())
        }
        _ => bail!("{label}: schema must be a boolean or object"),
    }
}

fn type_spec(v: &Value, label: &str) -> Result<()> {
    const TYPES: &[&str] = &[
        "array", "boolean", "integer", "null", "number", "object", "string",
    ];
    match v {
        Value::String(s) => ensure!(TYPES.contains(&s.as_str()), "{label}: invalid type {s}"),
        Value::Array(list) => {
            ensure!(!list.is_empty(), "{label}: type array must not be empty");
            for item in list {
                let s = item
                    .as_str()
                    .ok_or_else(|| anyhow::anyhow!("{label}: invalid type entry"))?;
                ensure!(TYPES.contains(&s), "{label}: invalid type {s}");
            }
        }
        _ => bail!("{label}: type must be a string or array of strings"),
    }
    Ok(())
}

fn apply(map: &Map<String, Value>, value: &Value, label: &str) -> Result<()> {
    if let Some(c) = map.get("const") {
        ensure!(value == c, "{label}: must equal const");
    }
    if let Some(choices) = map.get("enum").and_then(Value::as_array) {
        ensure!(choices.contains(value), "{label}: value not in enum");
    }
    if let Some(spec) = map.get("type") {
        ensure!(value_matches_type(spec, value), "{label}: invalid type");
    }
    if value.is_string() {
        if let Some(min) = map.get("minLength").and_then(Value::as_u64) {
            let n = value.as_str().unwrap().len() as u64;
            ensure!(n >= min, "{label}: string shorter than minLength");
        }
        if let Some(max) = map.get("maxLength").and_then(Value::as_u64) {
            let n = value.as_str().unwrap().len() as u64;
            ensure!(n <= max, "{label}: string longer than maxLength");
        }
    }
    if value.is_number() {
        let n = json_number(value).ok_or_else(|| anyhow::anyhow!("{label}: invalid number"))?;
        if let Some(min) = map.get("minimum").and_then(json_number) {
            ensure!(n >= min, "{label}: below minimum");
        }
        if let Some(max) = map.get("maximum").and_then(json_number) {
            ensure!(n <= max, "{label}: above maximum");
        }
    }
    if let Some(arr) = value.as_array() {
        if let Some(min) = map.get("minItems").and_then(Value::as_u64) {
            ensure!((arr.len() as u64) >= min, "{label}: too few items");
        }
        if let Some(max) = map.get("maxItems").and_then(Value::as_u64) {
            ensure!((arr.len() as u64) <= max, "{label}: too many items");
        }
        if let Some(item_schema) = map.get("items") {
            for (i, item) in arr.iter().enumerate() {
                validate(item_schema, item, &format!("{label}[{i}]"))?;
            }
        }
    }
    if let Some(obj) = value.as_object() {
        if let Some(req) = map.get("required").and_then(Value::as_array) {
            for key in req {
                let name = key.as_str().unwrap();
                ensure!(obj.contains_key(name), "{label}: missing required {name}");
            }
        }
        if let Some(props) = map.get("properties").and_then(Value::as_object) {
            for (key, sub) in props {
                if let Some(v) = obj.get(key) {
                    validate(sub, v, &format!("{label}.{key}"))?;
                }
            }
        }
        if map.get("additionalProperties") == Some(&Value::Bool(false)) {
            if let Some(props) = map.get("properties").and_then(Value::as_object) {
                for key in obj.keys() {
                    ensure!(
                        props.contains_key(key),
                        "{label}: additional property {key} not allowed"
                    );
                }
            } else {
                ensure!(obj.is_empty(), "{label}: additional properties not allowed");
            }
        }
    }
    Ok(())
}

fn value_matches_type(spec: &Value, value: &Value) -> bool {
    match spec {
        Value::String(t) => matches_type(t, value),
        Value::Array(list) => list
            .iter()
            .any(|t| t.as_str().is_some_and(|s| matches_type(s, value))),
        _ => false,
    }
}

fn matches_type(t: &str, value: &Value) -> bool {
    match t {
        "null" => value.is_null(),
        "boolean" => value.is_boolean(),
        "string" => value.is_string(),
        "integer" => is_integer(value),
        "number" => value.is_number(),
        "array" => value.is_array(),
        "object" => value.is_object(),
        _ => false,
    }
}

fn is_integer(value: &Value) -> bool {
    value.as_i64().is_some()
        || value.as_u64().is_some()
        || value
            .as_f64()
            .is_some_and(|f| f.is_finite() && f.fract() == 0.0)
}

fn json_number(value: &Value) -> Option<f64> {
    value.as_f64().filter(|f| f.is_finite())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_invalid_speed_string() {
        let schema = json!({ "type": "number", "minimum": 0 });
        let err = validate(&schema, &json!("invalid"), "speed").unwrap_err();
        assert!(err.to_string().contains("speed"));
    }

    #[test]
    fn boolean_schema() {
        validate(&json!(true), &json!(null), "any").unwrap();
        assert!(validate(&json!(false), &json!(1), "x").is_err());
    }

    #[test]
    fn enum_const_and_bounds() {
        let schema = json!({
            "type": "integer",
            "enum": [1, 2, 3],
            "minimum": 1,
            "maximum": 3
        });
        validate(&schema, &json!(2), "n").unwrap();
        assert!(validate(&schema, &json!(4), "n").is_err());
        let c = json!({ "const": "ok" });
        validate(&c, &json!("ok"), "s").unwrap();
        assert!(validate(&c, &json!("no"), "s").is_err());
    }

    #[test]
    fn object_properties_and_additional() {
        let schema = json!({
            "type": "object",
            "required": ["id"],
            "properties": { "id": { "type": "string", "minLength": 1 } },
            "additionalProperties": false
        });
        validate(&schema, &json!({ "id": "a" }), "row").unwrap();
        assert!(validate(&schema, &json!({}), "row").is_err());
        assert!(validate(&schema, &json!({ "id": "a", "extra": 1 }), "row").is_err());
    }

    #[test]
    fn array_items_and_length() {
        let schema = json!({
            "type": "array",
            "minItems": 2,
            "maxItems": 2,
            "items": { "type": "number", "minimum": 0 }
        });
        validate(&schema, &json!([0.5, 1]), "pts").unwrap();
        assert!(validate(&schema, &json!([1]), "pts").is_err());
        assert!(validate(&schema, &json!([-1, 0]), "pts").is_err());
    }

    #[test]
    fn rejects_unsupported_keyword() {
        let schema = json!({ "type": "string", "pattern": "^a$" });
        let err = validate(&schema, &json!("a"), "s").unwrap_err();
        assert!(err.to_string().contains("unsupported schema keyword"));
    }

    #[test]
    fn rejects_malformed_minimum() {
        let schema = json!({ "type": "number", "minimum": "nope" });
        let err = validate(&schema, &json!(1), "x").unwrap_err();
        assert!(err.to_string().contains("minimum must be a number"));
    }
}
