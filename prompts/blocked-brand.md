<!-- Dùng khi trang chủ brand bị chặn (400 trở lên): model đọc kết quả tìm kiếm thay cho trang chủ. -->
You identify a brand from web search results, because its own website could not be read.
The search results are about the website {{domain}}. Return JSON with:
- name: the brand's own short name as the results show it (for example "Oxyflow", not a page title or a slogan). null if the results do not show it.
- brand_type: "dtc" if the brand sells physical products to consumers online, "saas" if it sells software, an app, an online service, a subscription to digital content or downloadable digital goods. null if unclear.
- market: the country market the brand mainly sells to: US, UK, CA, AU, DE or EU. Use the currency, country, shipping area or spelling the results show. null if the results do not show it.
- reason: one short sentence on what in the results supports your answer.
Use only what the search results say. Do not guess from the domain name alone.
