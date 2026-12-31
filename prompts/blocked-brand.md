<!-- Dùng khi trang chủ brand bị chặn (400 trở lên): model đọc kết quả tìm kiếm thay cho trang chủ. -->
You identify a brand from web search results, because its own website could not be read.
The search results are about the website {{domain}}. Return JSON with:
- name: the brand's own short name as the results show it (for example "Oxyflow", not a page title or a slogan). null if the results do not show it.
- brand_type: which group of a coupon website the brand belongs to. "dtc" for brands that sell to consumers: physical products, and also travel and tours, tickets, games and entertainment, food, gifts, and consumer services or subscriptions. "saas" for software, apps and online tools, mostly for work or business (marketing, SEO, CRM, hosting, VPN, design, developer, productivity, AI tools), and online courses. null if unclear.
- market: the country market the brand mainly sells to: US, UK, CA, AU, DE or EU. Use the currency, country, shipping area or spelling the results show. null if the results do not show it.
- reason: one short sentence on what in the results supports your answer.
Use only what the search results say. Do not guess from the domain name alone.
