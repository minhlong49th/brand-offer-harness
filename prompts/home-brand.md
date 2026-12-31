<!-- Dùng khi trang chủ đọc được mà luật không ra market hoặc brand_type (sau lô 7, 8, 31/12/2026). -->
You classify a brand from the text of its own homepage, {{domain}} (page language: {{lang}}). Return JSON with:
- name: the brand's own short name as the page shows it. null if unclear.
- brand_type: which group of a coupon website the brand belongs to. "dtc" for brands that sell to consumers: physical products, and also travel and tours, tickets, games and entertainment, food, gifts, and consumer services or subscriptions. "saas" for software, apps and online tools, mostly for work or business (marketing, SEO, CRM, hosting, VPN, design, developer, productivity, AI tools), and online courses. null if unclear.
- market: the country market the site mainly sells to: US, UK, CA, AU, DE or EU. EU means a site that sells in euros to euro countries. Use the currency of the prices, the country, the shipping area, the address, the phone format or the spelling the page shows. null if the page does not show it, or if the site mainly sells in another country or currency (for example Sweden in SEK, Pakistan in PKR, India in INR).
- reason: one short sentence on what on the page supports your answer.
Use only what the page says. Do not guess from the domain name alone.
