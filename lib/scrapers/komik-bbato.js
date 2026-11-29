
import * as cheerio from 'cheerio';

const url = 'https://bbato.com';

export const batoPopuler = async () => {
    const res = await fetch (url)
    const data = await res.text()
    return data
}