import { Request, Response, Router } from "express";
import twilio from "twilio";
import { AppDeps } from "../deps";
import { HttpError, forbidden } from "../errors";
import { requireAuth } from "../middleware/auth";
import { logger } from "../logger";
import { persistTurn } from "../services/turns";

const VoiceResponse = twilio.twiml.VoiceResponse;
const MAX_TURNS_PER_CALL = 8;
const LANG = {
  en: { speech: "en-IN", say: { voice: "Polly.Aditi", language: "en-IN" } },
  hi: { speech: "hi-IN", say: { voice: "Polly.Aditi", language: "hi-IN" } },
} as const;
type Lang = keyof typeof LANG;

const T = {
  welcome: "Welcome to Brightline Fiber. For questions about your service, press 1 or say support. To speak with a person, press 2 or say agent. For Hindi, press 3.",
  prompt: { en: "Go ahead, how can I help you?", hi: "बताइए, मैं आपकी कैसे मदद कर सकती हूँ?" },
  more: { en: "Is there anything else I can help with?", hi: "क्या मैं और कुछ मदद कर सकती हूँ?" },
  bye: { en: "Thank you for calling Brightline Fiber. Goodbye.", hi: "ब्राइटलाइन फाइबर को कॉल करने के लिए धन्यवाद। नमस्कार।" },
  noAgents: { en: "All our agents are busy right now. We have logged your request and will call you back. Goodbye.", hi: "अभी सभी एजेंट व्यस्त हैं। हमने आपका अनुरोध दर्ज कर लिया है और जल्द ही आपको कॉल करेंगे। नमस्कार।" },
  handoff: { en: "Connecting you to a human agent. Please hold.", hi: "आपको एक मानव एजेंट से जोड़ रहे हैं। कृपया प्रतीक्षा करें।" },
};

export function telephonyRoutes(deps: AppDeps) {
  const { cfg, prisma, voice } = deps;
  const r = Router();

  const xml = (res: Response, vr: InstanceType<typeof VoiceResponse>) => res.type("text/xml").send(vr.toString());
  const lang = (req: Request): Lang => (req.query.lang === "hi" ? "hi" : "en");
  const url = (path: string, l: Lang) => `${cfg.PUBLIC_API_URL}${path}?lang=${l}`;

  // Twilio signs every webhook; reject anything that is not from Twilio (disable only for local testing).
  r.use("/telephony/voice", verifyTwilio(cfg));
  r.use("/telephony/menu", verifyTwilio(cfg));
  r.use("/telephony/agent", verifyTwilio(cfg));

  r.post("/telephony/voice", (_req, res) => {
    const vr = new VoiceResponse();
    const g = vr.gather({ input: ["dtmf", "speech"], numDigits: 1, timeout: 5, speechTimeout: "auto", action: url("/telephony/menu", "en"), method: "POST", language: "en-IN", hints: "support, agent" } as any);
    g.say(LANG.en.say as any, T.welcome);
    vr.redirect({ method: "POST" }, `${cfg.PUBLIC_API_URL}/telephony/voice`); // no input: repeat the menu
    xml(res, vr);
  });

  r.post("/telephony/menu", (req, res) => {
    const choice = String(req.body.Digits ?? req.body.SpeechResult ?? "").toLowerCase().trim();
    const vr = new VoiceResponse();
    if (choice === "1" || choice.includes("support")) {
      vr.redirect({ method: "POST" }, url("/telephony/agent", "en"));
    } else if (choice === "3" || choice.includes("hindi")) {
      vr.redirect({ method: "POST" }, url("/telephony/agent", "hi"));
    } else if (choice === "2" || choice.includes("agent") || choice.includes("person") || choice.includes("human")) {
      handoff(vr, "en");
    } else {
      vr.say(LANG.en.say as any, "Sorry, I didn't get that.");
      vr.redirect({ method: "POST" }, `${cfg.PUBLIC_API_URL}/telephony/voice`);
    }
    xml(res, vr);
  });

  function handoff(vr: InstanceType<typeof VoiceResponse>, l: Lang) {
    vr.say(LANG[l].say as any, T.handoff[l]);
    if (cfg.HUMAN_AGENT_NUMBER) vr.dial(cfg.HUMAN_AGENT_NUMBER);
    else {
      vr.say(LANG[l].say as any, T.noAgents[l]);
      vr.hangup();
    }
  }

  r.post("/telephony/agent", async (req, res) => {
    const l = lang(req);
    const callSid = String(req.body.CallSid ?? "");
    const speech = String(req.body.SpeechResult ?? "").trim();
    const vr = new VoiceResponse();
    const listen = (prompt: string) => {
      const g = vr.gather({ input: ["speech"], timeout: 6, speechTimeout: "auto", action: url("/telephony/agent", l), method: "POST", language: LANG[l].speech } as any);
      g.say(LANG[l].say as any, prompt);
      vr.say(LANG[l].say as any, T.bye[l]);
      vr.hangup();
    };

    if (!speech) return xml(res, (listen(T.prompt[l]), vr));

    try {
      const turn = await voice.turnText(speech, l, false);
      const saved = await persistTurn(prisma, cfg, { turn, channel: "PHONE", callSid });
      if (turn.escalate) {
        vr.say(LANG[l].say as any, turn.answer);
        handoff(vr, l);
        return xml(res, vr);
      }
      const count = await prisma.turn.count({ where: { conversationId: saved.conversationId } });
      if (count >= MAX_TURNS_PER_CALL) {
        vr.say(LANG[l].say as any, `${turn.answer} ${T.bye[l]}`);
        vr.hangup();
        return xml(res, vr);
      }
      listen(`${turn.answer} ${T.more[l]}`);
    } catch (e) {
      logger.error({ err: e, callSid }, "telephony turn failed");
      handoff(vr, l); // never leave a caller in silence
    }
    xml(res, vr);
  });

  // Short-lived Twilio Access Token so the web console can place a WebRTC call to the same IVR flow.
  r.get("/telephony/token", requireAuth(cfg), (req, res) => {
    const { TWILIO_ACCOUNT_SID: sid, TWILIO_API_KEY: key, TWILIO_API_SECRET: secret, TWILIO_TWIML_APP_SID: app } = cfg;
    if (!sid || !key || !secret || !app) throw new HttpError(503, "Twilio is not configured on this deployment");
    const token = new twilio.jwt.AccessToken(sid, key, secret, { identity: req.user!.id, ttl: 3600 });
    token.addGrant(new twilio.jwt.AccessToken.VoiceGrant({ outgoingApplicationSid: app, incomingAllow: false }));
    res.json({ token: token.toJwt(), identity: req.user!.id });
  });
  return r;
}

function verifyTwilio(cfg: AppDeps["cfg"]) {
  return (req: Request, _res: Response, next: (e?: unknown) => void) => {
    if (!cfg.TWILIO_VALIDATE_SIGNATURE) return next();
    const sig = req.header("x-twilio-signature") ?? "";
    const ok = !!cfg.TWILIO_AUTH_TOKEN && twilio.validateRequest(cfg.TWILIO_AUTH_TOKEN, sig, `${cfg.PUBLIC_API_URL}${req.originalUrl}`, req.body ?? {});
    next(ok ? undefined : forbidden("Invalid Twilio signature"));
  };
}
