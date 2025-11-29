use std::fs::File;
use std::io::Write;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use futures_util::{StreamExt, SinkExt};
use uuid::Uuid;
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use tokio_tungstenite::tungstenite::handshake::client::Request;
use std::time::Duration;
use tokio::time::timeout;
use sha2::{Sha256, Digest};

const TRUSTED_CLIENT_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_FULL_VERSION: &str = "130.0.2849.68";
const WINDOWS_FILE_TIME_EPOCH: i64 = 11644473600;

fn generate_sec_ms_gec_token() -> String {
    let ticks = ((chrono::Utc::now().timestamp() + WINDOWS_FILE_TIME_EPOCH) as u64 * 10_000_000) as u128;
    let rounded_ticks = ticks - (ticks % 3_000_000_000);
    let str_to_hash = format!("{}{}", rounded_ticks, TRUSTED_CLIENT_TOKEN);
    
    let mut hasher = Sha256::new();
    hasher.update(str_to_hash.as_bytes());
    let result = hasher.finalize();
    hex::encode(result).to_uppercase()
}

pub struct EdgeTTS {
    voice: String,
    lang: String,
    rate: String,
    volume: String,
    output_format: String,
    timeout: Duration,
}

impl EdgeTTS {
    pub fn new(voice: Option<String>, rate: Option<String>, volume: Option<String>) -> Self {
        EdgeTTS {
            voice: voice.unwrap_or_else(|| "zh-CN-XiaoyiNeural".to_string()),
            lang: "zh-CN".to_string(),
            rate: rate.unwrap_or_else(|| "default".to_string()),
            volume: volume.unwrap_or_else(|| "default".to_string()),
            output_format: "audio-24khz-48kbitrate-mono-mp3".to_string(),
            timeout: Duration::from_secs(10),
        }
    }

    async fn connect_websocket(&self) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, Box<dyn std::error::Error>> {
        let url = format!(
            "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken={}&Sec-MS-GEC={}&Sec-MS-GEC-Version=1-{}",
            TRUSTED_CLIENT_TOKEN,
            generate_sec_ms_gec_token(),
            CHROMIUM_FULL_VERSION
        );

        let request = Request::builder()
            .uri(&url)
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0")
            .header("Origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold")
            .header("Pragma", "no-cache")
            .header("Cache-Control", "no-cache")
            .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
            .header("Accept-Encoding", "gzip, deflate, br")
            .header("Accept", "*/*")
            .header("Connection", "Upgrade")
            .header("Upgrade", "websocket")
            .header("Sec-WebSocket-Version", "13")
            .header("Sec-WebSocket-Extensions", "permessage-deflate; client_max_window_bits")
            .header("Sec-WebSocket-Key", BASE64.encode(Uuid::new_v4().as_bytes()))
            .header("Host", "speech.platform.bing.com")
            .body(())?;
        println!("[EdgeTTS-Rust] >>> request:\n{}", request.uri());
        let (ws_stream, response) = connect_async(request).await?;
        println!("[EdgeTTS-Rust] <<< upgrade headers:");
        for (key, value) in response.headers() {
            println!("{}: {}", key, value.to_str().unwrap_or("<binary>"));
        }
        Ok(ws_stream)
    }

    pub async fn tts_promise(&self, text: &str, output_path: &str) -> Result<(), Box<dyn std::error::Error>> {
        let mut ws_stream = self.connect_websocket().await?;

        // 发送配置消息
        let config_msg = format!(
            "Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{{\"context\":{{\"synthesis\":{{\"audio\":{{\"metadataoptions\":{{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"true\"}},\"outputFormat\":\"{}\"}}}}}}}}",
            self.output_format
        );
        println!("[EdgeTTS-Rust] >>> speech.config:\n{}", config_msg);
        ws_stream.send(Message::Text(config_msg)).await?;

        // 创建输出文件
        let mut file = File::create(output_path)?;

        // 发送 SSML 消息
        let request_id = Uuid::new_v4();
        let ssml = format!(
            "X-RequestId:{}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n<speak version=\"1.0\" xmlns=\"http://www.w3.org/2001/10/synthesis\" xmlns:mstts=\"https://www.w3.org/2001/mstts\" xml:lang=\"{}\"><voice name=\"{}\"><prosody rate=\"{}\" pitch=\"default\" volume=\"{}\">{}</prosody></voice></speak>",
            request_id,
            self.lang,
            self.voice,
            self.rate,
            self.volume,
            text
        );
        println!("[EdgeTTS-Rust] >>> ssml:\n{}", ssml);

        // 使用超时包装整个操作
        timeout(self.timeout, async {
            ws_stream.send(Message::Text(ssml)).await?;

            // 处理响应
            while let Some(msg) = ws_stream.next().await {
                match msg? {
                    Message::Binary(data) => {
                        let preview_len = data.len().min(200);
                        println!(
                            "[EdgeTTS-Rust] <<< binary ({} bytes) header:\n{}",
                            data.len(),
                            String::from_utf8_lossy(&data[..preview_len])
                        );
                        if let Some(index) = data.windows(12).position(|window| window == b"Path:audio\r\n") {
                            let audio_data = &data[index + 12..];
                            file.write_all(audio_data)?;
                        }
                    }
                    Message::Text(text) => {
                        println!("[EdgeTTS-Rust] <<< text:\n{}", text);
                        if text.contains("Path:turn.end") {
                            break;
                        }
                    }
                    _ => {}
                }
            }

            Ok::<(), Box<dyn std::error::Error>>(())
        }).await.map_err(|_| Box::<dyn std::error::Error>::from("Operation timed out"))??;

        Ok(())
    }
}

#[tauri::command]
pub async fn run_edge_tts(text: String, outputfile: String, voice: String, rate: String, volume: String) -> Result<String, String> {
    let tts = EdgeTTS::new(
        Some(voice),
        Some(rate),
        Some(volume)
    );

    match tts.tts_promise(&text, &outputfile).await {
        Ok(_) => Ok("TTS completed successfully".to_string()),
        Err(e) => Err(format!("TTS failed: {}", e))
    }
}
