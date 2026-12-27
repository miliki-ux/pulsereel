const fs = require("fs");
const { TextAnalysisClient, AzureKeyCredential } = require("@azure/ai-language-text");
const config = require("./config");

let languageClient = null;

function getLanguageClient() {
  if (!config.language.endpoint || !config.language.key) return null;
  if (!languageClient) {
    languageClient = new TextAnalysisClient(
      config.language.endpoint,
      new AzureKeyCredential(config.language.key)
    );
  }
  return languageClient;
}

function parseSafetyResponse(data) {
  const categories = {};
  let maxSeverity = 0;
  for (const item of data.categoriesAnalysis || []) {
    categories[item.category] = item.severity;
    if (item.severity > maxSeverity) maxSeverity = item.severity;
  }
  return { checked: true, flagged: maxSeverity >= 2, maxSeverity, categories };
}

async function moderateText(text) {
  if (!config.contentSafety.endpoint || !config.contentSafety.key || !text.trim()) {
    return { checked: false, flagged: false, maxSeverity: 0, categories: {} };
  }
  try {
    const res = await fetch(
      `${config.contentSafety.endpoint}/contentsafety/text:analyze?api-version=2024-09-01`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Ocp-Apim-Subscription-Key": config.contentSafety.key
        },
        body: JSON.stringify({ text: String(text).slice(0, 10000) })
      }
    );
    if (!res.ok) return { checked: false, flagged: false, maxSeverity: 0, error: `HTTP ${res.status}` };
    return parseSafetyResponse(await res.json());
  } catch (err) {
    return { checked: false, flagged: false, maxSeverity: 0, error: err.message };
  }
}

async function moderateImage(filePath) {
  if (!config.contentSafety.endpoint || !config.contentSafety.key || !fs.existsSync(filePath)) {
    return { checked: false, flagged: false, maxSeverity: 0, categories: {} };
  }
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0 || stat.size > 4 * 1024 * 1024) {
      return { checked: false, flagged: false, maxSeverity: 0, error: "Thumbnail size out of 4MB limit" };
    }
    const base64 = fs.readFileSync(filePath).toString("base64");
    const res = await fetch(
      `${config.contentSafety.endpoint}/contentsafety/image:analyze?api-version=2024-09-01`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Ocp-Apim-Subscription-Key": config.contentSafety.key
        },
        body: JSON.stringify({ image: { content: base64 } })
      }
    );
    if (!res.ok) return { checked: false, flagged: false, maxSeverity: 0, error: `HTTP ${res.status}` };
    return parseSafetyResponse(await res.json());
  } catch (err) {
    return { checked: false, flagged: false, maxSeverity: 0, error: err.message };
  }
}

async function analyzeLanguage(text) {
  const client = getLanguageClient();
  const clean = String(text || "").trim().slice(0, 5000);
  if (!client || !clean) {
    return {
      sentiment: "neutral",
      sentimentScores: { positive: 0, neutral: 1, negative: 0 },
      tags: []
    };
  }

  let sentiment = "neutral";
  let sentimentScores = { positive: 0, neutral: 1, negative: 0 };
  let tags = [];

  try {
    const [sentRes] = await client.analyze("SentimentAnalysis", [clean]);
    if (sentRes && !sentRes.error) {
      sentiment = sentRes.sentiment;
      sentimentScores = sentRes.confidenceScores;
    }
  } catch (err) {
    console.warn("[AI Language] SentimentAnalysis warning:", err.message);
  }

  try {
    const [kpRes] = await client.analyze("KeyPhraseExtraction", [clean]);
    if (kpRes && !kpRes.error && Array.isArray(kpRes.keyPhrases)) {
      const seen = new Set();
      for (const phrase of kpRes.keyPhrases) {
        const t = String(phrase).trim().toLowerCase().slice(0, 40);
        if (t && t.length >= 2 && !seen.has(t)) {
          seen.add(t);
          tags.push(t);
        }
        if (tags.length >= 10) break;
      }
    }
  } catch (err) {
    console.warn("[AI Language] KeyPhraseExtraction warning:", err.message);
  }

  return { sentiment, sentimentScores, tags };
}

module.exports = { moderateText, moderateImage, analyzeLanguage };
