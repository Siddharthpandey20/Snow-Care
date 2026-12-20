# Hindi glossary

SnowCare's Hindi interface uses one term per concept. `frontend/src/i18n/i18n.test.ts` fails the build if a
listed variant to avoid appears in any Hindi string, and also checks that every key exists in both languages,
uses the same placeholders and is written in Devanagari.

**Review status.** The Hindi text was written and checked for consistency by the developer tooling, and its
rendering was verified in a browser (Noto Sans Devanagari, matras not clipped, no overflow at 390 px or 320 px; see the
`language-mobile-a11y` e2e flow). It has **not** been reviewed by a native-speaker domain expert (for example a
district disaster-management or PWD officer in J&K). That review is the remaining step before field use.
Kashmiri and Urdu, which many people in Kupwara read, are not provided.

| Concept | Hindi used | Avoid | Notes |
|---|---|---|---|
| snow clearance | सफ़ाई (बर्फ़-सफ़ाई) | सफाई, क्लीयरेंस, निकासी | With nukta throughout. |
| recommendation (noun) | सिफ़ारिश | सिफारिश | "Next recommendation": अगली सिफ़ारिश. |
| recommended (adjective) | अनुशंसित | सुझाई गई | Formal register used in government Hindi. |
| approve / approved | स्वीकृत करें / स्वीकृत | मंज़ूर, अनुमोदित | Reject: अस्वीकार करें. |
| override | ओवरराइड | — | Loanword kept; it names a specific audited action. |
| operator | ऑपरेटर | संचालक | |
| shift (machine work period) | पाली | शिफ्ट, शिफ़्ट | |
| deadline | समय-सीमा | डेडलाइन, समयसीमा | |
| road segment | सड़क खंड | सेगमेंट | |
| blocked (road) | अवरुद्ध | — | "बंद" only in narrative text ("road closed by snow"). |
| partially passable | सीमित (धीमी आवाजाही) | — | |
| medical facility | स्वास्थ्य केंद्र | सुविधा | अस्पताल only where the facility is a hospital. |
| need / requirement | ज़रूरत / आवश्यकता | जरूरत | आवश्यकता for a recorded medical-access requirement. |
| simulated / simulation | सिम्युलेटेड / सिमुलेशन | सिमुलेटेड, सिम्युलेशन | Synthetic data: कृत्रिम. |
| field report | फ़ील्ड रिपोर्ट | फील्ड रिपोर्ट | |
| critical / high / moderate urgency | गंभीर / उच्च / मध्यम | — | Entered by an authorised operator; never inferred. |
| audit history | ऑडिट इतिहास | — | |
| snow density | घनत्व (किग्रा/घन मी.) | — | Units written out in Devanagari abbreviations. |
