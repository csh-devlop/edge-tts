const WebSocket = require('ws');
const crypto = require('crypto');
const { v4: uuidv4, parse: uuidParse } = require('uuid');
const fs = require('fs');

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const CHROMIUM_FULL_VERSION = '130.0.2849.68';
const WINDOWS_FILE_TIME_EPOCH = 11644473600;

/**
 * 生成 Sec-MS-GEC token
 */
function generateSecMsGecToken() {
    const unixSeconds = BigInt(Math.floor(Date.now() / 1000));
    let ticks = (unixSeconds + BigInt(WINDOWS_FILE_TIME_EPOCH)) * BigInt(10_000_000);
    const interval = BigInt(3_000_000_000);
    ticks -= ticks % interval;
    const strToHash = `${ticks}${TRUSTED_CLIENT_TOKEN}`;

    const hash = crypto.createHash('sha256');
    hash.update(strToHash);
    return hash.digest('hex').toUpperCase();
}


class EdgeTTS {
    constructor(voice, rate, volume) {
        this.voice = voice || 'zh-CN-XiaoyiNeural';
        this.lang = 'zh-CN';
        this.rate = rate || 'default';
        this.volume = volume || 'default';
        this.outputFormat = 'audio-24khz-48kbitrate-mono-mp3';
        this.timeout = 60000; // 60秒超时以等待 turn.end
        this.idleCompleteMs = 2000;
    }

    /**
     * 连接到 WebSocket
     */
    async connectWebSocket() {
        const secMsGec = generateSecMsGecToken();
        const url = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=1-${CHROMIUM_FULL_VERSION}`;
        console.log('[EdgeTTS-JS] >>> request:\n');
        console.log(url);
        
        const keyBytes = Buffer.from(uuidParse(uuidv4()));

        const ws = new WebSocket(url, {
            perMessageDeflate: false,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
                'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
                'Pragma': 'no-cache',
                'Cache-Control': 'no-cache',
                'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
                'Accept-Encoding': 'gzip, deflate, br',
                'Accept': '*/*',
                'Connection': 'Upgrade',
                'Upgrade': 'websocket',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': keyBytes.toString('base64'),
                'Sec-WebSocket-Extensions': 'permessage-deflate; client_max_window_bits',
                'Referer': 'https://www.bing.com/',
                'Host': 'speech.platform.bing.com'
            }
        });

        return new Promise((resolve, reject) => {
            ws.on('open', () => resolve(ws));
            ws.on('upgrade', (res) => {
                console.log('[EdgeTTS-JS] <<< upgrade headers:');
                console.log(res.headers);
            });
            ws.on('error', reject);
        });
    }

    /**
     * 文本转语音
     * @param {string} text - 要转换的文本
     * @param {string} outputPath - 输出文件路径
     * @returns {Promise<void>}
     */
    async ttsPromise(text, outputPath) {
        const ws = await this.connectWebSocket();
        const fileStream = fs.createWriteStream(outputPath);

        return new Promise((resolve, reject) => {
            let receivedAudio = false;
            let settled = false;
            let inactivityTimer;
            const finalizeSuccess = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                if (inactivityTimer) clearTimeout(inactivityTimer);
                try { ws.close(); } catch {}
                fileStream.end();
                resolve();
            };
            const finalizeFailure = (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                if (inactivityTimer) clearTimeout(inactivityTimer);
                try { ws.close(); } catch {}
                fileStream.end();
                reject(err);
            };
            const scheduleIdleComplete = () => {
                if (inactivityTimer) clearTimeout(inactivityTimer);
                inactivityTimer = setTimeout(() => {
                    if (receivedAudio && !settled) finalizeSuccess();
                }, this.idleCompleteMs);
            };
            let timeoutId = setTimeout(() => {
                finalizeFailure(new Error('Operation timed out'));
            }, this.timeout);

            const requestId = uuidv4();

            const timestampConfig = new Date().toISOString();
            const configMsg = `Content-Type:application/json; charset=utf-8\r\nX-RequestId:${requestId}\r\nX-Timestamp:${timestampConfig}\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"outputFormat":"${this.outputFormat}"}}}}`;
            console.log(`[EdgeTTS-JS] >>> speech.config:\n\n${configMsg}`);
            ws.send(configMsg);

            const timestampSsml = new Date().toISOString();
            const ssml = `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${timestampSsml}\r\nPath:ssml\r\n\r\n<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="${this.lang}"><voice name="${this.voice}">${text}</voice></speak>`;
            console.log(`[EdgeTTS-JS] >>> ssml:\n\n${ssml}`);
            ws.send(ssml);
            

            ws.on('message', (data, isBinary) => {
                if (!isBinary && typeof data === 'string') {
                    console.log('[EdgeTTS-JS] <<< text:\n');
                    console.log(data);
                    if (data.includes('Path:turn.end')) {
                        finalizeSuccess();
                    }
                    return;
                }

                const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
                const headerMarker = Buffer.from('Path:audio\r\n');
                const audioIndex = buffer.indexOf(headerMarker);
                if (audioIndex !== -1) {
                    const delimiter = Buffer.from('\r\n\r\n');
                    const headerEnd = buffer.indexOf(delimiter, audioIndex + headerMarker.length);
                    const audioData = headerEnd !== -1 ? buffer.slice(headerEnd + delimiter.length) : buffer.slice(audioIndex + headerMarker.length);
                    if (audioData.length) {
                        receivedAudio = true;
                        fileStream.write(audioData);
                        console.log(`[EdgeTTS-JS] <<< binary (${audioData.length} bytes) header contains Path:audio`);
                        scheduleIdleComplete();
                    }
                }
            });

            ws.on('error', (error) => {
                if (receivedAudio) {
                    console.warn(`WebSocket error after receiving audio: ${error.message}`);
                    finalizeSuccess();
                } else {
                    finalizeFailure(error);
                }
            });

            ws.on('close', (code, reason) => {
                const reasonStr = reason instanceof Buffer ? reason.toString('utf8') : reason;
                if (code !== 1000) {
                    console.warn(`WebSocket closed unexpectedly: ${code} ${reasonStr}`);
                } else {
                    console.log(`WebSocket closed: ${code} ${reasonStr}`);
                }
                if (receivedAudio) {
                    finalizeSuccess();
                } else if (!settled) {
                    finalizeFailure(new Error(`WebSocket closed: ${code} ${reasonStr || ''}`));
                }
            });
        });
    }
}

/**
 * 运行 Edge TTS
 * @param {string} text - 要转换的文本
 * @param {string} outputFile - 输出文件路径
 * @param {string} voice - 语音名称
 * @param {string} rate - 语速
 * @param {string} volume - 音量
 * @returns {Promise<string>}
 */
async function runEdgeTTS(text, outputFile, voice, rate, volume) {
    try {
        const tts = new EdgeTTS(voice, rate, volume);
        await tts.ttsPromise(text, outputFile);
        return 'TTS completed successfully';
    } catch (error) {
        throw new Error(`TTS failed: ${error.message}`);
    }
}

module.exports = {
    EdgeTTS,
    runEdgeTTS
};
