// The chat page's own words (web/src/pages/Chat.tsx): header, buttons and states. Imported by the page,
// so the customer sees no text that is not in this file.
export const PAGE_TEXT = {
  assistant: { en: "Automated assistant", hinglish: "Automated assistant", hi: "Automated assistant · स्वचालित सहायक", ta: "Automated assistant · தானியங்கி உதவியாளர்" },
  team: { en: "Dellivery team", hinglish: "Dellivery team", hi: "Dellivery टीम", ta: "Dellivery குழு" },
  placeholder: { en: "Type a message", hinglish: "Message likhiye", hi: "संदेश लिखें", ta: "செய்தியை எழுதுங்கள்" },
  send: { en: "Send", hinglish: "Bhejein", hi: "भेजें", ta: "அனுப்பு" },
  sending: { en: "Sending…", hinglish: "Bhej rahe hain…", hi: "भेजा जा रहा है…", ta: "அனுப்புகிறது…" },
  failed: { en: "Not sent.", hinglish: "Nahi gaya.", hi: "नहीं भेजा गया।", ta: "அனுப்பப்படவில்லை." },
  too_long: { en: "This message is too long. Please send a shorter one.", hinglish: "Yeh message bahut lamba hai. Chhota message bhejiye.", hi: "यह संदेश बहुत लंबा है। छोटा संदेश भेजें।", ta: "இந்தச் செய்தி மிக நீளமானது. சுருக்கமாக அனுப்புங்கள்." },
  retry: { en: "Retry", hinglish: "Phir bhejein", hi: "फिर भेजें", ta: "மீண்டும் அனுப்பு" },
  typing: { en: "Writing a reply…", hinglish: "Jawab likh rahe hain…", hi: "जवाब लिखा जा रहा है…", ta: "பதில் எழுதுகிறது…" },
  closed: { en: "You stopped messages from us. This chat is closed.", hinglish: "Aapne hamare messages band kar diye hain. Yeh chat band hai.", hi: "आपने हमारे संदेश बंद कर दिए हैं। यह चैट बंद है।", ta: "எங்கள் செய்திகளை நிறுத்திவிட்டீர்கள். இந்த உரையாடல் முடிந்தது." },
  load_failed: { en: "Could not open this chat. Check your internet connection.", hinglish: "Chat nahi khuli. Apna internet check kijiye.", hi: "चैट नहीं खुली। अपना इंटरनेट देखें।", ta: "உரையாடலைத் திறக்க முடியவில்லை. இணைய இணைப்பைச் சரிபாருங்கள்." },
  try_again: { en: "Try again", hinglish: "Phir try karein", hi: "फिर कोशिश करें", ta: "மீண்டும் முயலுங்கள்" },
  not_found: { en: "This chat link does not work. Please open the latest link we sent you.", hinglish: "Yeh chat link kaam nahi kar raha. Hamara bheja naya link kholiye.", hi: "यह चैट लिंक काम नहीं कर रहा। हमारा भेजा नया लिंक खोलें।", ta: "இந்த இணைப்பு வேலை செய்யவில்லை. நாங்கள் அனுப்பிய புதிய இணைப்பைத் திறக்கவும்." },
} as const;
