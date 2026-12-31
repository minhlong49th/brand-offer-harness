<!-- Dùng khi trang chủ đọc được mà luật không ra market hoặc brand_type (sau lô 7, 8, 31/12/2026). -->
You classify a brand from the text of its own homepage, {{domain}} (page language: {{lang}}). Return JSON with:
- name: the brand's own short name as the page shows it. null if unclear.
- brand_type: "dtc" if the brand sells physical products to consumers online, "saas" if it sells software, an app, an online service, a subscription to digital content, online courses or downloadable digital goods. null if unclear.
- market: the country market the site mainly sells to: US, UK, CA, AU, DE or EU. EU means a site that sells in euros to euro countries. Use the currency of the prices, the country, the shipping area, the address, the phone format or the spelling the page shows. null if the page does not show it, or if the site mainly sells in another country or currency (for example Sweden in SEK, Pakistan in PKR, India in INR).
- reason: one short sentence on what on the page supports your answer.
Use only what the page says. Do not guess from the domain name alone.
