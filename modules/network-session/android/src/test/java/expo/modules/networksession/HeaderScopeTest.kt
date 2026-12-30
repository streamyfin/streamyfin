package expo.modules.networksession

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HeaderScopeTest {
  @Test
  fun theSameHostAndPortAreCovered() {
    assertTrue(HeaderScope.covers("http://jf.example:8096/a", "http://JF.example:8096/b"))
    assertTrue(HeaderScope.covers("https://jf.example/a", "https://jf.example:443/b"))
    // A Docker service or a LAN name.
    assertTrue(HeaderScope.covers("http://jf_box:8096/a", "http://jf_box:8096/b"))
  }

  @Test
  fun httpsIsCoveredFromHttpAndNotTheOtherWay() {
    assertTrue(HeaderScope.covers("http://jf.example/a", "https://jf.example/a"))
    assertTrue(HeaderScope.covers("http://jf.example:8096/a", "https://jf.example:8096/a"))
    assertFalse(HeaderScope.covers("https://jf.example/a", "http://jf.example/a"))
  }

  @Test
  fun anotherHostOrPortIsNot() {
    assertFalse(HeaderScope.covers("https://jf.example/a", "https://login.example/a"))
    assertFalse(HeaderScope.covers("https://jf.example/a", "https://www.jf.example/a"))
    assertFalse(HeaderScope.covers("http://jf.example:8096/a", "http://jf.example:8920/a"))
    assertFalse(HeaderScope.covers("http://jf.example:8096/a", "https://jf.example/a"))
  }

  @Test
  fun whatIsNotAnAddressIsNot() {
    assertFalse(HeaderScope.covers("https://jf.example/a", "not a url"))
    assertFalse(HeaderScope.covers("", "https://jf.example/a"))
  }
}
