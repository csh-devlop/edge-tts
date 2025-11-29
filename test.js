const { EdgeTTS } = require('./TTS/edge_tts');

async function test() {
    try {
        //泰语合成测试
        const tts = new EdgeTTS('th-TH-PremwadeeNeural', '0%', '0%');
        await tts.ttsPromise('ฮัลโหล ฉันออกอากาศรอบด้าน! สนับสนุนหลายภาษาเสียงระดับชีวิตการเรียนรู้ด้วยตนเองการโต้ตอบด้วยตนเองกลยุทธ์เนื้อหาอัจฉริยะหน่วยความจำระยะยาว!', 'output-th.mp3');
        console.log('TTS completed th');
        //英语合成测试
        const tts1 = new EdgeTTS('en-US-EmmaNeural', '0%', '0%');
        await tts1.ttsPromise('If you haven bought our shower gel, you should really try it and have a high-end experience', 'output-en.mp3');
        console.log('TTS completed en');
    } catch (error) {
        console.error('Error:', error.message);
    }
}

test();
