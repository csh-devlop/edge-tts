const { EdgeTTS } = require('./TTS/edge_tts');

async function test() {
    try {
        const tts = new EdgeTTS('zh-CN-XiaoxiaoNeural', '0%', '0%');
        await tts.ttsPromise('你好，全能播！我已成功完成语音转化。', 'output.mp3');
        console.log('TTS completed');
    } catch (error) {
        console.error('Error:', error.message);
    }
}

test();
