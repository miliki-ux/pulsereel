const { TextAnalysisClient, AzureKeyCredential } = require("@azure/ai-language-text");
const config = require("./env");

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

async function moderateText(text) {
  if (!config.contentSafety.endpoint || !config.contentSafety.key) {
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

    if (!res.ok) {
      return { checked: false, flagged: false, maxSeverity: 0, error: `HTTP ${res.status}` };
    }

    const data = await res.json();
    const categories = {};
    let maxSeverity = 0;
    for (const item of data.categoriesAnalysis || []) {
      categories[item.category] = item.severity;
      if (item.severity > maxSeverity) maxSeverity = item.severity;
    }

    return {
      checked: true,
      flagged: maxSeverity >= 2,
      maxSeverity,
      categories
    };
  } catch (err) {
    return { checked: false, flagged: false, maxSeverity: 0, error: err.message };
  }
}

async function analyzeSentiment(text) {
  const client = getLanguageClient();
  if (!client) {
    return { checked: false, sentiment: "neutral", confidenceScores: { positive: 0, neutral: 1, negative: 0 } };
  }

  try {
    const [result] = await client.analyze("SentimentAnalysis", [String(text).slice(0, 5000)]);
    if (!result || result.error) {
      return { checked: false, sentiment: "neutral", confidenceScores: { positive: 0, neutral: 1, negative: 0 } };
    }
    return {
      checked: true,
      sentiment: result.sentiment,
      confidenceScores: result.confidenceScores
    };
  } catch (err) {
    return { checked: false, sentiment: "neutral", error: err.message };
  }
}

module.exports = { moderateText, analyzeSentiment };
