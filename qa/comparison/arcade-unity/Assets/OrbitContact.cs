using UnityEngine;
public class OrbitContact : MonoBehaviour
{
    public OrbitBreaker game;
    void OnCollisionEnter(Collision contact) { game.Hit(contact.gameObject); }
}
