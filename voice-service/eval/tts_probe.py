"""Quick check that Gemini TTS works with your key: writes tts_probe.wav. Run: python -m eval.tts_probe  (needs GOOGLE_API_KEY)."""
import asyncio

from app.config import get_settings
from app.providers.gemini_speech import GeminiTTS


async def main() -> None:
    s = get_settings()
    print("model:", s.gemini_tts_model, "voice:", s.gemini_tts_voice)
    out = await GeminiTTS(s).synthesize("Hello! The Plus plan costs seven hundred ninety nine rupees per month.", "en")
    if not out:
        print("No audio came back.")
        return
    open("tts_probe.wav", "wb").write(out.audio)
    print(f"OK: wrote tts_probe.wav ({len(out.audio)} bytes, {out.mime}). Open it and listen.")


asyncio.run(main())
