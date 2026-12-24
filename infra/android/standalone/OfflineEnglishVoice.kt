package com.voicefleet.app

import android.speech.tts.TextToSpeech

object OfflineEnglishVoice {
    fun select(tts:TextToSpeech?):Boolean {
        if(tts==null)return false
        return runCatching {
            val candidates=tts.voices.orEmpty().map { voice -> SpeechVoiceCandidate(voice,voice.locale.language=="en",voice.isNetworkConnectionRequired,
                TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in voice.features.orEmpty(),voice.quality,voice.latency,voice.name) }
            SpeechVoiceRank.select(candidates).any { runCatching { tts.setVoice(it)==TextToSpeech.SUCCESS }.getOrDefault(false) }
        }.getOrDefault(false)
    }
}
