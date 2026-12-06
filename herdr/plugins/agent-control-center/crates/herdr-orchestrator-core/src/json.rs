//! Serialización compatible con Python `json.dumps(..., sort_keys=True)` (separadores `", "` y `": "`,
//! escape ASCII). Permite que el hash de confirmación coincida con el de la skill Python.

use serde_json::Value;

/// Sustituye cada carácter no ASCII por `\uXXXX` (pares sustitutos para fuera del BMP).
pub fn ascii_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_ascii() {
            out.push(c);
        } else {
            let mut units = [0u16; 2];
            for unit in c.encode_utf16(&mut units) {
                out.push_str(&format!("\\u{unit:04x}"));
            }
        }
    }
    out
}

/// Equivalente a `json.dumps(value, sort_keys=True)` de Python.
pub fn python_dumps(value: &Value) -> String {
    let mut out = String::new();
    write(value, &mut out);
    out
}

fn write(value: &Value, out: &mut String) {
    match value {
        Value::Object(map) => {
            out.push('{');
            // serde_json::Map sin `preserve_order` ya está ordenado por clave (orden de puntos de código).
            for (i, (key, item)) in map.iter().enumerate() {
                if i > 0 {
                    out.push_str(", ");
                }
                out.push_str(&ascii_escape(&Value::String(key.clone()).to_string()));
                out.push_str(": ");
                write(item, out);
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push_str(", ");
                }
                write(item, out);
            }
            out.push(']');
        }
        Value::String(_) => out.push_str(&ascii_escape(&value.to_string())),
        other => out.push_str(&other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sha2::{Digest, Sha256};

    #[test]
    fn matches_python_reference_vector() {
        // Vector obtenido con Python 3: json.dumps(v, sort_keys=True).
        let value = json!({"b": [1, "ó 🚀", 1.5, -2], "a": {"x": null, "y": true, "z": "\u{1b}\n\"/"}, "": [], "e": {}});
        let text = python_dumps(&value);
        assert_eq!(
            text,
            concat!(
                r#"{"": [], "a": {"x": null, "y": true, "z": "\u001b\n\"/"}, "b": [1, ""#,
                "\\u00f3 \\ud83d\\ude80",
                r#"", 1.5, -2], "e": {}}"#
            )
        );
        let digest: String = Sha256::digest(text.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(
            digest,
            "f99c51643e0b90b39b8f067c8e893df9e7de9eaef120f62a7d46dbd66acd8066"
        );
    }
}
