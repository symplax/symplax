/**
 * Which name redirects to an app's custom domain, and the DNS record names shown for both.
 *
 *     npx tsx tests/domain-alias.test.ts
 */
import { domainAliasFor, redirectsFor, dnsRecordName } from '../src/lib/domain-alias';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

check('example.com gets www.example.com', domainAliasFor('example.com') === 'www.example.com');
check('www.example.com gets example.com', domainAliasFor('www.example.com') === 'example.com');
check('a three-part root like shop.co.uk counts as a root', domainAliasFor('shop.co.uk') === 'www.shop.co.uk' && domainAliasFor('www.shop.com.ng') === 'shop.com.ng');
check('a deliberate subdomain gets nothing', domainAliasFor('app.example.com') === null && domainAliasFor('www.app.example.com') === null);
check('our own subdomains get nothing', domainAliasFor('myapp.symplax.app') === null);
check('the redirect goes to the domain, lower-cased', JSON.stringify(redirectsFor({ domain: 'Example.com' })) === JSON.stringify([{ from: 'www.example.com', to: 'example.com' }]));
check('turned off, there is none', redirectsFor({ domain: 'example.com', redirectWww: false }).length === 0);
check('record names: @ for the root, then the labels before it', dnsRecordName('example.com') === '@' && dnsRecordName('www.example.com') === 'www' && dnsRecordName('a.b.example.com') === 'a.b' && dnsRecordName('shop.co.uk') === '@');

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
